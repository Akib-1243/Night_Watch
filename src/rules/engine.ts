/**
 * Rule engine (doc 03 §2 - exact semantics).
 *
 * - Skip `enabled:false`. Order by `priority` asc, then `id` asc by code point.
 * - For every operator except `is_missing`, a leaf is false when the fact is
 *   missing/null or of a type the operator/value does not accept - including
 *   `neq` and `not_in`.
 * - `not` flips the child.
 */

import type { CompiledRule, Cond, CompiledRuleset, FraudReason, ReasonCode } from '../types.js';
import { assumptions } from '../config/assumptions.js';

export type FactLookup = (keyword: string) => unknown;

/** A fact is present when it is neither undefined nor null. */
function isPresent(value: unknown): value is unknown {
  return value !== undefined && value !== null;
}

function sameType(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return true;
  return typeof a === typeof b;
}

/**
 * Evaluate a leaf condition.
 */
export function evalLeaf(cond: { fact: string; op: string; value?: unknown }, get: FactLookup): boolean {
  const factValue = get(cond.fact);

  if (cond.op === 'is_missing') {
    return !isPresent(factValue);
  }

  // Every other operator: a missing/null fact makes the leaf false.
  if (!isPresent(factValue)) return false;

  switch (cond.op) {
    case 'eq': {
      const value = cond.value;
      if (!sameType(factValue, value)) return false;
      if (typeof factValue === 'number' && typeof value === 'number') return factValue === value;
      if (typeof factValue === 'string' && typeof value === 'string') return factValue === value;
      if (typeof factValue === 'boolean' && typeof value === 'boolean') return factValue === value;
      if (factValue === null && value === null) return true;
      // Objects/arrays: same JSON structure.
      return JSON.stringify(factValue) === JSON.stringify(value);
    }
    case 'neq': {
      const value = cond.value;
      if (!sameType(factValue, value)) return false;
      if (typeof factValue === 'number' && typeof value === 'number') return factValue !== value;
      if (typeof factValue === 'string' && typeof value === 'string') return factValue !== value;
      if (typeof factValue === 'boolean' && typeof value === 'boolean') return factValue !== value;
      return JSON.stringify(factValue) !== JSON.stringify(value);
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof factValue !== 'number') return false;
      const value = cond.value;
      if (typeof value !== 'number') return false;
      switch (cond.op) {
        case 'gt':
          return factValue > value;
        case 'gte':
          return factValue >= value;
        case 'lt':
          return factValue < value;
        default:
          return factValue <= value;
      }
    }
    case 'in':
    case 'not_in': {
      const value = cond.value;
      if (!Array.isArray(value)) return false;
      const found = value.some((element) => {
        if (!sameType(factValue, element)) return false;
        if (typeof factValue === 'number' && typeof element === 'number') {
          return factValue === element;
        }
        if (typeof factValue === 'string' && typeof element === 'string') {
          return factValue === element;
        }
        if (typeof factValue === 'boolean' && typeof element === 'boolean') {
          return factValue === element;
        }
        return JSON.stringify(factValue) === JSON.stringify(element);
      });
      return cond.op === 'in' ? found : !found;
    }
    case 'contains_any': {
      if (typeof factValue !== 'string') return false;
      const value = cond.value;
      if (!Array.isArray(value)) return false;
      if (value.length === 0) return false;
      const haystack = factValue.normalize('NFC').toLowerCase();
      return value.some((element) => {
        if (typeof element !== 'string') return false;
        const needle = element.normalize('NFC').toLowerCase();
        return haystack.includes(needle);
      });
    }
    default:
      return false;
  }
}

/**
 * Evaluate a condition tree.
 */
export function evalCond(cond: Cond, get: FactLookup): boolean {
  if ('all' in cond) {
    // An empty all is true.
    return cond.all.every((child) => evalCond(child, get));
  }
  if ('any' in cond) {
    // An empty any is false.
    return cond.any.some((child) => evalCond(child, get));
  }
  if ('not' in cond) {
    return !evalCond(cond.not, get);
  }
  return evalLeaf(cond, get);
}

export interface EngineResult {
  decision: 'APPROVE' | 'HOLD' | 'DECLINE';
  reasonCodes: ReasonCode[];
  matchedRules: string[];
  /** True when a matched rule asked for a freeze (and decides DECLINE). */
  freeze: boolean;
}

/**
 * Order rules by `priority` asc, then `id` asc by code point.
 */
export function orderRules(rules: CompiledRule[]): CompiledRule[] {
  return [...rules].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

const SEVERITY: Record<string, number> = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

/**
 * Run the live ruleset against the facts of the current event.
 */
export function evaluateRuleset(
  ruleset: CompiledRuleset,
  get: FactLookup,
): EngineResult {
  const matched: CompiledRule[] = [];

  for (const rule of orderRules(ruleset.rules)) {
    if (evalCond(rule.when, get)) {
      matched.push(rule);
      if (rule.stop) break;
    }
  }

  const matchedRules = matched.map((rule) => rule.id);

  if (matched.length === 0) {
    return {
      decision: ruleset.default.decision,
      reasonCodes: [ruleset.default.reason as ReasonCode],
      matchedRules: [],
      freeze: false,
    };
  }

  let decision: 'APPROVE' | 'HOLD' | 'DECLINE';
  switch (assumptions.aggregation) {
    case 'FIRST_MATCH':
      decision = matched[0].then.decision;
      break;
    case 'LAST_MATCH':
      decision = matched[matched.length - 1].then.decision;
      break;
    case 'MOST_SEVERE':
    default: {
      // Most severe wins; ties go to the earliest matched rule.
      let best = matched[0];
      for (const rule of matched) {
        if (SEVERITY[rule.then.decision] > SEVERITY[best.then.decision]) best = rule;
      }
      decision = best.then.decision;
      break;
    }
  }

  // Reason codes: the reasons of the matched rules in evaluation order,
  // de-duplicated, with NONE dropped.
  const reasonCodes: ReasonCode[] = [];
  for (const rule of matched) {
    const reason = rule.then.reason as ReasonCode;
    if (reason === 'NONE') continue;
    if (!reasonCodes.includes(reason)) reasonCodes.push(reason);
  }
  if (reasonCodes.length === 0) reasonCodes.push('NONE');

  // Freeze: a matched rule with then.decision == DECLINE and freeze true.
  const freeze = matched.some(
    (rule) => rule.then.decision === 'DECLINE' && rule.then.freeze === true,
  );

  return { decision, reasonCodes, matchedRules, freeze };
}

/**
 * Collect every fact keyword read by the enabled rules of the ruleset.
 *
 * `event.*` fields are NOT part of the `facts` output (doc 01 §4), and rules
 * skipped by an earlier `stop` still contribute their facts.
 */
export function collectFactKeywords(ruleset: CompiledRuleset): string[] {
  const keywords = new Set<string>();
  for (const rule of ruleset.rules) {
    collectCondFacts(rule.when, keywords);
  }
  return [...keywords];
}

function collectCondFacts(cond: Cond, out: Set<string>): void {
  if ('all' in cond) {
    for (const child of cond.all) collectCondFacts(child, out);
    return;
  }
  if ('any' in cond) {
    for (const child of cond.any) collectCondFacts(child, out);
    return;
  }
  if ('not' in cond) {
    collectCondFacts(cond.not, out);
    return;
  }
  if (cond.fact && !cond.fact.startsWith('event.') && !cond.fact.startsWith('__')) {
    out.add(cond.fact);
  }
}

/** Collect the `event.*` paths read by the enabled rules. */
export function collectEventPaths(ruleset: CompiledRuleset): string[] {
  const paths = new Set<string>();
  for (const rule of ruleset.rules) {
    collectCondEventPaths(rule.when, paths);
  }
  return [...paths];
}

function collectCondEventPaths(cond: Cond, out: Set<string>): void {
  if ('all' in cond) {
    for (const child of cond.all) collectCondEventPaths(child, out);
    return;
  }
  if ('any' in cond) {
    for (const child of cond.any) collectCondEventPaths(child, out);
    return;
  }
  if ('not' in cond) {
    collectCondEventPaths(cond.not, out);
    return;
  }
  if (cond.fact && cond.fact.startsWith('event.')) {
    out.add(cond.fact);
  }
}
