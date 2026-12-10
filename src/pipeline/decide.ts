/**
 * The decision pipeline (doc 01 §5, Problem Statement §10.2).
 *
 * Steps:
 *   1. Money in  -> credit (even if frozen) -> APPROVE ["NONE"].
 *   2. Frozen account (money out) -> DECLINE ["ACCOUNT_FROZEN"].
 *   3. Funds -> DECLINE ["INSUFFICIENT_FUNDS"].
 *   4. Rule engine on the live ruleset.
 *   5. Hold capacity -> HOLD becomes APPROVE ["HOLD_CAPACITY_EXCEEDED"].
 *   6. Freeze -> actions = [{type:"FREEZE", account_id}].
 *   7. Apply & store.
 *
 * Every state mutation of one event happens synchronously here: there is no
 * `await` between the funds check and the debit (doc 02 §5).
 */

import type {
  Action,
  CompiledRuleset,
  DecisionResponse,
  NightEvent,
  ReasonCode,
} from '../types.js';
import { isMoneyIn, isMoneyOut } from '../types.js';
import type { Ledger } from '../session/ledger.js';
import type { History } from '../session/history.js';
import { evaluateRuleset, collectFactKeywords, collectEventPaths } from '../rules/engine.js';
import { computeFeatures } from '../rules/features/compute.js';
import { FEATURES } from '../rules/features/registry.js';
import { computeBuiltin, readEventPath } from '../rules/facts.js';

export interface PipelineContext {
  event: NightEvent;
  now: number;
  ledger: Ledger;
  history: History;
  ruleset: CompiledRuleset;
  holdCapacityPerHour: number;
  fraudPayees: Set<string>;
  beneficiaryAdds: Map<string, number>;
}

export interface PipelineOutcome {
  response: DecisionResponse;
  /** Set when the event opened a hold, so the session can track it. */
  holdSeq: number | null;
  /** Set when the event was an approved INTERNAL transfer (receiver credited). */
  internalCredit: { accountId: string; amount: number } | null;
}

/** The plain ACK used for every non-money event (doc 01 §4). */
export function ackResponse(): DecisionResponse {
  return { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] };
}

/**
 * Compute the `facts` object for an event that reached the rule engine.
 *
 * Every built-in fact and feature read by any enabled rule of the live
 * ruleset - even rules skipped by an earlier `stop` - with null for missing.
 */
export function computeFacts(ctx: PipelineContext): Record<string, unknown> {
  const keywords = collectFactKeywords(ctx.ruleset);
  const facts: Record<string, unknown> = {};

  const balanceBefore = ctx.ledger.balanceOf(ctx.event.account_id ?? '');

  const featureCtx = {
    event: ctx.event,
    now: ctx.now,
    history: ctx.history,
  };

  for (const keyword of keywords) {
    if (FEATURES.has(keyword)) {
      const computed = computeFeatures([keyword], featureCtx);
      facts[keyword] = computed[keyword];
      continue;
    }
    const builtin = computeBuiltin(keyword, {
      event: ctx.event,
      now: ctx.now,
      balanceBefore,
      fraudPayees: ctx.fraudPayees,
      beneficiaryAdds: ctx.beneficiaryAdds,
    });
    facts[keyword] = builtin === undefined ? null : builtin;
  }

  return facts;
}

function factsText(facts: Record<string, unknown>): string {
  const entries = Object.entries(facts)
    .map(([key, value]) => `${key}=${value === null ? 'null' : String(value)}`)
    .join(', ');
  return entries;
}

/**
 * Run the pipeline for one valid, new money event.
 */
export function decideMoneyEvent(ctx: PipelineContext): PipelineOutcome {
  const { event, now, ledger } = ctx;

  // Step 1 - money coming in.
  if (isMoneyIn(event.type)) {
    const accountId = event.account_id!;
    ledger.credit(accountId, event.amount!);
    return {
      response: {
        decision: 'APPROVE',
        reason_codes: ['NONE'],
        matched_rules: [],
        actions: [],
        balance_after: ledger.balanceOf(accountId),
        facts: {},
        explanation: `Money in of ${event.amount} Taka credited to ${accountId}.`,
      },
      holdSeq: null,
      internalCredit: null,
    };
  }

  const accountId = event.account_id!;
  const amount = event.amount!;

  // Step 2 - frozen account.
  if (ledger.isFrozen(accountId)) {
    return {
      response: {
        decision: 'DECLINE',
        reason_codes: ['ACCOUNT_FROZEN'],
        matched_rules: [],
        actions: [],
        balance_after: ledger.balanceOf(accountId),
        facts: {},
        explanation: `Account ${accountId} is frozen; the payment of ${amount} Taka is declined.`,
      },
      holdSeq: null,
      internalCredit: null,
    };
  }

  // Step 3 - funds.
  if (ledger.balanceOf(accountId) < amount) {
    return {
      response: {
        decision: 'DECLINE',
        reason_codes: ['INSUFFICIENT_FUNDS'],
        matched_rules: [],
        actions: [],
        balance_after: ledger.balanceOf(accountId),
        facts: {},
        explanation: `Available balance ${ledger.balanceOf(accountId)} Taka is below the requested ${amount} Taka.`,
      },
      holdSeq: null,
      internalCredit: null,
    };
  }

  // Step 4 - rule engine.
  const facts = computeFacts(ctx);
  const eventPaths = collectEventPaths(ctx.ruleset);

  const get = (keyword: string): unknown => {
    if (keyword.startsWith('event.')) {
      const path = keyword.slice('event.'.length);
      return readEventPath(ctx.event, path);
    }
    if (Object.prototype.hasOwnProperty.call(facts, keyword)) {
      const value = facts[keyword];
      return value === null ? undefined : value;
    }
    return undefined;
  };
  // `eventPaths` is only used to keep the fact resolver honest; nothing else.
  void eventPaths;

  const engine = evaluateRuleset(ctx.ruleset, get);
  let decision = engine.decision;
  let reasonCodes: ReasonCode[] = engine.reasonCodes;
  const matchedRules = engine.matchedRules;

  // Step 5 - hold capacity.
  let holdSeq: number | null = null;
  if (decision === 'HOLD') {
    const used = ledger.usedCapacity(now);
    if (used >= ctx.holdCapacityPerHour) {
      decision = 'APPROVE';
      reasonCodes = ['HOLD_CAPACITY_EXCEEDED'];
    } else {
      ledger.consumeCapacity(now);
      holdSeq = event.seq;
    }
  }

  // Step 6 - freeze.
  const actions: Action[] = [];
  if (decision === 'DECLINE' && engine.freeze) {
    actions.push({ type: 'FREEZE', account_id: accountId });
  }

  // Step 7 - apply & store.
  let internalCredit: { accountId: string; amount: number } | null = null;
  if (decision === 'APPROVE') {
    ledger.credit(accountId, -amount);
    const target = ledger.internalCreditTarget(event);
    if (target) {
      ledger.credit(target, amount);
      internalCredit = { accountId: target, amount };
    }
  } else if (decision === 'HOLD') {
    ledger.reserve(accountId, amount);
  }
  if (actions.length > 0) {
    ledger.freeze(accountId);
  }

  const explanation =
    `${decision} by ${matchedRules.length > 0 ? matchedRules.join(', ') : 'the ruleset default'}` +
    ` (${reasonCodes.join(', ')}); facts: ${factsText(facts)}.`;

  return {
    response: {
      decision,
      reason_codes: reasonCodes,
      matched_rules: matchedRules,
      actions,
      balance_after: ledger.balanceOf(accountId),
      facts,
      explanation,
    },
    holdSeq,
    internalCredit,
  };
}
