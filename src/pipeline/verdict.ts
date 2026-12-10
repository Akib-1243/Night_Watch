/**
 * Analyst verdicts (doc 01 §7, Problem Statement §10.4).
 *
 * - Stored decision of `ref_seq` was HOLD and the hold is still open:
 *   FRAUD -> release the reserved amount to the sender;
 *   LEGIT -> capture it (final debit) and, for an INTERNAL transfer, credit
 *   the receiver.
 * - Every other case: no money effect.
 * - A FRAUD verdict on a TRANSFER (whatever its decision) marks
 *   `counterparty.account_id` as a confirmed fraudster for the rest of the
 *   night.
 */

import type { NightEvent } from '../types.js';
import type { Ledger, Hold } from '../session/ledger.js';

export interface VerdictContext {
  ledger: Ledger;
  /** The stored decision of `ref_seq`, if it was processed. */
  stored: { decision: string; holdSeq: number | null } | undefined;
  /** The event of `ref_seq`, if it was processed (needed to find the payee). */
  referencedEvent: NightEvent | undefined;
}

export interface VerdictOutcome {
  /** Money that moved because of the verdict. */
  released: number;
  captured: number;
  credited: { accountId: string; amount: number } | null;
  /** The payee account confirmed as a fraudster by this verdict. */
  confirmedFraudPayee: string | null;
}

/**
 * Apply an ANALYST_VERDICT. Synchronous: no awaits, no interleaving.
 */
export function applyVerdict(
  event: NightEvent,
  ctx: VerdictContext,
): VerdictOutcome {
  const outcome: VerdictOutcome = {
    released: 0,
    captured: 0,
    credited: null,
    confirmedFraudPayee: null,
  };

  const refSeq = event.ref_seq!;
  const verdict = event.verdict!;

  // A FRAUD verdict on a TRANSFER confirms the payee, whatever we decided
  // about that transfer (Problem Statement §10.4).
  if (verdict === 'FRAUD') {
    const referencedEvent = ctx.referencedEvent;
    if (referencedEvent && referencedEvent.type === 'TRANSFER') {
      const payee = referencedEvent.counterparty?.account_id;
      if (payee) {
        ctx.ledger.fraudPayees.add(payee);
        outcome.confirmedFraudPayee = payee;
      }
    }
  }

  const hold = ctx.ledger.holds.get(refSeq);
  if (!hold || hold.resolved) return outcome;

  // Only a HOLD that is still open has a money effect.
  if (ctx.stored?.decision !== 'HOLD') return outcome;

  if (verdict === 'FRAUD') {
    ctx.ledger.release(hold.accountId, hold.amount);
    hold.resolved = true;
    outcome.released = hold.amount;
  } else {
    ctx.ledger.capture(hold.accountId, hold.amount);
    hold.resolved = true;
    outcome.captured = hold.amount;
    if (hold.creditAccountId) {
      ctx.ledger.credit(hold.creditAccountId, hold.amount);
      outcome.credited = { accountId: hold.creditAccountId, amount: hold.amount };
    }
  }

  return outcome;
}

export type { Hold };
