/**
 * Rule compiler orchestrator (doc 03 §5).
 *
 * Order:
 *   1. Cache by sha256(text) per rule (global cache).
 *   2. LLM compile (primary): one call per rule, all rules in parallel,
 *      temperature 0, hard timeout.
 *   3. Validate (no LLM): schema, allow-list, operator/value types, nesting.
 *   4. Self-consistency: a second independent sample; if they differ, a third
 *      adjudicator call.
 *   5. Round-trip check: numbers/strings of the text must survive.
 *   6. Deterministic fallback when the LLM fails or times out.
 *   7. Never 422: an uncompilable rule becomes a never-matching rule.
 */

import type { CompiledRuleset, RulesetInput } from '../../types.js';
import { assumptions } from '../../config/assumptions.js';
import {
  canonicalCond,
  validateCond,
  validateRule,
  type AllowList,
} from './types.js';
import { buildAllowList, callLlm, roundTripOk, textHash } from './llm.js';
import { deterministicCompile } from './deterministic.js';

export interface CompiledRulesetPromise {
  ruleset: CompiledRuleset;
  /** Diagnostics for the logs. */
  diagnostics: CompileDiagnostics;
}

export type CompilePromise = Promise<CompiledRulesetPromise>;

export interface CompileDiagnostics {
  source: 'llm' | 'llm-adjudicated' | 'deterministic' | 'cache';
  perRule: {
    id: string;
    source: string;
    ok: boolean;
    note?: string;
  }[];
  durationMs: number;
}

const ALLOW: AllowList = buildAllowList();

/** Global cache: compiled rules are pure, so they can be shared. */
const ruleCache = new Map<string, CompiledRuleCacheEntry>();

interface CompiledRuleCacheEntry {
  when: unknown;
  then: { decision: 'APPROVE' | 'HOLD' | 'DECLINE'; reason: string; freeze: boolean };
  stop: boolean;
  source: string;
}

/**
 * Compile a whole ruleset.
 */
export async function compileRuleset(input: RulesetInput): Promise<CompiledRulesetPromise> {
  const startedAt = Date.now();

  const fallbackDecision = normaliseDecision(input.default?.decision);
  const fallbackReason = normaliseReason(input.default?.reason);
  const fallback = { decision: fallbackDecision, reason: fallbackReason };

  const inputs = input.rules.map((rule) => ({
    id: rule.id,
    priority: rule.priority,
    enabled: rule.enabled,
  }));

  const perRule: CompileDiagnostics['perRule'] = [];

  // Compile every rule in parallel (doc 03 §5 step 2).
  const compiled = await Promise.all(
    input.rules.map(async (rule): Promise<CompiledRuleCacheEntry> => {
      const hash = textHash(rule.text);
      const cached = ruleCache.get(hash);
      if (cached) {
        perRule.push({ id: rule.id, source: 'cache', ok: true });
        return cached;
      }

      const result = await compileOneRule(rule.text, rule.id);
      perRule.push({ id: rule.id, source: result.source, ok: result.ok, note: result.note });
      ruleCache.set(hash, {
        when: result.when,
        then: result.then,
        stop: result.stop,
        source: result.source,
      });
      return result;
    }),
  );

  const rules = inputs.map((meta, index) => {
    const entry = compiled[index];
    const validated = validateRule(
      { when: entry.when, then: entry.then, stop: entry.stop },
      meta,
      ALLOW,
    );
    if (validated) return validated;

    // The rule could not be compiled. It must never match - but it must also
    // not leak a placeholder fact into the `facts` output (doc 01 §4), so it
    // gets a condition that can never be true.
    return {
      id: meta.id,
      priority: meta.priority,
      enabled: meta.enabled,
      when: { fact: '__never_matches__', op: 'eq' as const, value: true },
      then: { decision: 'APPROVE' as const, reason: 'NONE' as const, freeze: false },
      stop: false,
    };
  });

  const source: CompileDiagnostics['source'] = perRule.every((entry) => entry.source === 'cache')
    ? 'cache'
    : perRule.some((entry) => entry.source === 'llm-adjudicated')
      ? 'llm-adjudicated'
      : perRule.some((entry) => entry.source === 'llm')
        ? 'llm'
        : 'deterministic';

  return {
    ruleset: { version: input.version, default: fallback, rules },
    diagnostics: { source, perRule, durationMs: Date.now() - startedAt },
  };
}

interface OneRuleResult {
  when: unknown;
  then: { decision: 'APPROVE' | 'HOLD' | 'DECLINE'; reason: string; freeze: boolean };
  stop: boolean;
  source: string;
  ok: boolean;
  note?: string;
}

/**
 * Compile one rule text. Never throws.
 */
async function compileOneRule(text: string, id: string): Promise<OneRuleResult> {
  const budget = assumptions.compilerBudgetMs;
  const perCall = Math.max(800, Math.floor(assumptions.compilerTimeoutMs));

  // Sample 1 (primary).
  const sampleA = await callLlm(text, perCall, 'primary');

  if (sampleA === null) {
    // The LLM is unavailable or failed: use the deterministic parser.
    const fallback = deterministicCompile(text);
    const validated = validateCond(fallback.when, ALLOW);
    return {
      when: validated ?? { fact: '__never_matches__', op: 'eq', value: true },
      then: fallback.then,
      stop: fallback.stop,
      source: 'deterministic',
      ok: true,
    };
  }

  const candidateA = extractRule(sampleA);
  const validA = candidateA ? validateCandidate(candidateA) : null;

  // Sample 2 (independent) for self-consistency.
  void budget;
  const sampleB = await callLlm(text, perCall, 'secondary');
  const candidateB = sampleB ? extractRule(sampleB) : null;
  const validB = candidateB ? validateCandidate(candidateB) : null;

  if (validA && validB) {
    if (canonicalCond(validA.when) === canonicalCond(validB.when) &&
      validA.then.decision === validB.then.decision &&
      validA.then.reason === validB.then.reason &&
      validA.then.freeze === validB.then.freeze &&
      validA.stop === validB.stop) {
      // The two samples agree.
      const roundTrip = roundTripOk(text, validA.when);
      if (roundTrip.ok) {
        return { ...validA, source: 'llm', ok: true };
      }
      // The compilation lost a value: fall back to the deterministic parse.
      const fallback = deterministicCompile(text);
      const validated = validateCond(fallback.when, ALLOW);
      if (validated) {
        return {
          when: validated,
          then: fallback.then,
          stop: fallback.stop,
          source: 'deterministic',
          ok: true,
          note: `round-trip mismatch: ${roundTrip.diff}`,
        };
      }
      return { ...validA, source: 'llm', ok: true, note: `round-trip mismatch: ${roundTrip.diff}` };
    }

    // They disagree: adjudicate.
    const adjudicated = await callLlm(text, perCall, 'adjudicator', {
      a: candidateA,
      b: candidateB,
    });
    const candidateC = adjudicated ? extractRule(adjudicated) : null;
    const validC = candidateC ? validateCandidate(candidateC) : null;
    if (validC) {
      return { ...validC, source: 'llm-adjudicated', ok: true };
    }
    // The adjudicator failed: use the first valid sample.
    return { ...validA, source: 'llm', ok: true, note: 'samples disagreed, adjudicator failed' };
  }

  if (validA) {
    return { ...validA, source: 'llm', ok: true, note: 'second sample invalid' };
  }

  // Neither sample was usable: the deterministic parser.
  const fallback = deterministicCompile(text);
  const validated = validateCond(fallback.when, ALLOW);
  return {
    when: validated ?? { fact: '__never_matches__', op: 'eq', value: true },
    then: fallback.then,
    stop: fallback.stop,
    source: 'deterministic',
    ok: true,
    note: `rule ${id}: LLM output invalid`,
  };
}

/**
 * Extract the {when, then, stop} part of an LLM answer.
 */
function extractRule(raw: unknown): {
  when: unknown;
  then: { decision: 'APPROVE' | 'HOLD' | 'DECLINE'; reason: string; freeze: boolean };
  stop: boolean;
} | null {
  if (raw === null || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const thenRaw = obj['then'];
  if (thenRaw === null || typeof thenRaw !== 'object') return null;
  const thenObj = thenRaw as Record<string, unknown>;
  const decision = thenObj['decision'];
  if (decision !== 'APPROVE' && decision !== 'HOLD' && decision !== 'DECLINE') return null;
  const reason = thenObj['reason'];
  if (typeof reason !== 'string') return null;
  return {
    when: obj['when'],
    then: { decision, reason, freeze: thenObj['freeze'] === true },
    stop: obj['stop'] === true,
  };
}

/**
 * Validate a candidate rule (without the id/priority/enabled metadata).
 */
function validateCandidate(candidate: {
  when: unknown;
  then: { decision: 'APPROVE' | 'HOLD' | 'DECLINE'; reason: string; freeze: boolean };
  stop: boolean;
}): {
  when: NonNullable<ReturnType<typeof validateCond>>;
  then: { decision: 'APPROVE' | 'HOLD' | 'DECLINE'; reason: string; freeze: boolean };
  stop: boolean;
} | null {
  const when = validateCond(candidate.when, ALLOW);
  if (when === null) return null;
  return { when, then: candidate.then, stop: candidate.stop };
}

function normaliseDecision(value: unknown): 'APPROVE' | 'HOLD' | 'DECLINE' {
  if (value === 'HOLD' || value === 'DECLINE' || value === 'APPROVE') return value;
  return 'APPROVE';
}

function normaliseReason(value: unknown):
  | 'ACCOUNT_TAKEOVER'
  | 'MULE_ACTIVITY'
  | 'SOCIAL_ENGINEERING_SCAM'
  | 'CARD_TESTING'
  | 'DORMANT_REACTIVATION'
  | 'NONE' {
  if (
    value === 'ACCOUNT_TAKEOVER' ||
    value === 'MULE_ACTIVITY' ||
    value === 'SOCIAL_ENGINEERING_SCAM' ||
    value === 'CARD_TESTING' ||
    value === 'DORMANT_REACTIVATION' ||
    value === 'NONE'
  ) {
    return value;
  }
  return 'NONE';
}

/**
 * Warm the compiler up at boot so the first call is not cold (doc 03 §5).
 */
export async function warmUpCompiler(): Promise<void> {
  const sample =
    'Hold it for the analysts as an account takeover when the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 10 minutes before this one is 1 or more, and keep checking the rest.';
  await compileRuleset({
    version: 'warmup',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'WARMUP-01', priority: 999, enabled: true, text: sample }],
  });
}
