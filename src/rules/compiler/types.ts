/**
 * Compiler types and validation (doc 03 §3, §6).
 *
 * The compiled form is:
 *   Cond  = {fact, op, value?} | {all: [...]} | {any: [...]} | {not: Cond}
 *   Rule  = {id, priority, enabled, when, then:{decision, reason, freeze}, stop}
 */

import type { CompiledRule, CompiledRuleset, Cond, FraudReason, Op } from '../../types.js';

export const REASON_CODES: FraudReason[] = [
  'ACCOUNT_TAKEOVER',
  'MULE_ACTIVITY',
  'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING',
  'DORMANT_REACTIVATION',
  'NONE',
];

export const OPERATORS: Op[] = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'not_in',
  'contains_any',
  'is_missing',
];

export const MAX_NESTING = 5;

/**
 * The keyword allow-list: event paths, built-in facts and feature keywords.
 * A fact outside this list is *not* an error - it becomes a missing fact.
 */
export interface AllowList {
  /** `event.*` dotted paths the compiler may use. */
  eventPaths: Set<string>;
  builtins: Set<string>;
  features: Set<string>;
}

export function isAllowedFact(fact: string, allow: AllowList): boolean {
  if (allow.builtins.has(fact)) return true;
  if (allow.features.has(fact)) return true;
  if (fact.startsWith('event.')) return allow.eventPaths.has(fact);
  return false;
}

/**
 * Validate a compiled condition tree. Returns the sanitised condition, or
 * null when the structure is unusable.
 *
 * Unknown facts are KEPT as missing-fact leaves (doc 03 §3) - they are simply
 * false at evaluation time.
 */
export function validateCond(cond: unknown, allow: AllowList, depth = 0): Cond | null {
  if (cond === null || typeof cond !== 'object' || Array.isArray(cond)) return null;
  if (depth > MAX_NESTING) return null;

  const obj = cond as Record<string, unknown>;

  if (Array.isArray(obj['all'])) {
    const children = obj['all']
      .map((child) => validateCond(child, allow, depth + 1))
      .filter((child): child is Cond => child !== null);
    // An invalid child becomes an always-false leaf rather than being dropped:
    // dropping it would change "all of these" into a weaker condition.
    const resolved = obj['all'].map((child) => validateCond(child, allow, depth + 1));
    return { all: resolved.map((child) => child ?? FALSE_LEAF) };
  }
  if (Array.isArray(obj['any'])) {
    const resolved = obj['any'].map((child) => validateCond(child, allow, depth + 1));
    return { any: resolved.map((child) => child ?? FALSE_LEAF) };
  }
  if (obj['not'] !== undefined) {
    const child = validateCond(obj['not'], allow, depth + 1);
    return { not: child ?? FALSE_LEAF };
  }

  const fact = obj['fact'];
  const op = obj['op'];
  if (typeof fact !== 'string' || typeof op !== 'string') return null;
  if (!(OPERATORS as string[]).includes(op)) return null;

  const value = obj['value'];

  // Type checks between the operator and the value.
  switch (op) {
    case 'eq':
    case 'neq':
      if (value !== undefined && !isScalar(value)) return null;
      break;
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      if (typeof value !== 'number' || !Number.isInteger(value)) return null;
      break;
    case 'in':
    case 'not_in':
      if (!Array.isArray(value)) return null;
      break;
    case 'contains_any':
      if (!Array.isArray(value)) return null;
      if (value.some((element) => typeof element !== 'string')) return null;
      break;
    case 'is_missing':
      break;
  }

  const leaf: { fact: string; op: Op; value?: unknown } = { fact, op: op as Op };
  if (op !== 'is_missing') leaf.value = value;

  // The allow-list check is informational: an unknown fact stays as a
  // missing-fact leaf (doc 03 §3), it is NOT dropped.
  if (!isAllowedFact(fact, allow)) {
    leaf.fact = fact;
  }
  return leaf;
}

const FALSE_LEAF: Cond = { fact: '__never_matches__', op: 'eq', value: true };

function isScalar(value: unknown): boolean {
  return (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null
  );
}

export interface ValidatedRule {
  id: string;
  priority: number;
  enabled: boolean;
  when: Cond;
  then: { decision: 'APPROVE' | 'HOLD' | 'DECLINE'; reason: FraudReason; freeze: boolean };
  stop: boolean;
}

/**
 * Validate one compiled rule against the allow-list.
 */
export function validateRule(
  raw: unknown,
  input: { id: string; priority: number; enabled: boolean },
  allow: AllowList,
): ValidatedRule | null {
  if (raw === null || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const thenRaw = obj['then'];
  if (thenRaw === null || typeof thenRaw !== 'object') return null;
  const thenObj = thenRaw as Record<string, unknown>;

  const decision = thenObj['decision'];
  if (decision !== 'APPROVE' && decision !== 'HOLD' && decision !== 'DECLINE') return null;

  const reason = thenObj['reason'];
  if (typeof reason !== 'string' || !(REASON_CODES as string[]).includes(reason)) return null;

  // Freeze is only allowed on a DECLINE rule.
  const freeze = thenObj['freeze'] === true && decision === 'DECLINE';

  const when = validateCond(obj['when'], allow);
  if (when === null) return null;

  const stop = obj['stop'] === true;

  return {
    id: input.id,
    priority: input.priority,
    enabled: input.enabled,
    when,
    then: { decision, reason: reason as FraudReason, freeze },
    stop,
  };
}

/**
 * Validate a whole compiled ruleset. Every rule must validate; a broken rule
 * becomes a never-matching rule rather than failing the ruleset.
 */
export function validateRuleset(
  raw: unknown,
  inputs: { id: string; priority: number; enabled: boolean }[],
  allow: AllowList,
  fallback: { decision: 'APPROVE' | 'HOLD' | 'DECLINE'; reason: FraudReason },
  version: string,
): CompiledRuleset {
  const rules: CompiledRule[] = [];
  const byId = new Map<string, unknown>();
  if (raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>)['rules'])) {
    for (const rule of (raw as Record<string, unknown>)['rules'] as unknown[]) {
      if (rule && typeof rule === 'object') {
        const id = (rule as Record<string, unknown>)['id'];
        if (typeof id === 'string') byId.set(id, rule);
      }
    }
  }

  for (const input of inputs) {
    const candidate = byId.get(input.id);
    const validated = candidate ? validateRule(candidate, input, allow) : null;
    if (validated) {
      rules.push(validated);
    } else {
      rules.push({
        id: input.id,
        priority: input.priority,
        enabled: input.enabled,
        when: { fact: '__never_matches__', op: 'eq', value: true },
        then: { decision: 'APPROVE', reason: 'NONE', freeze: false },
        stop: false,
      });
    }
  }

  return { version, default: fallback, rules };
}

/**
 * Canonical form of a condition, used to compare two independent samples
 * (self-consistency, doc 03 §5 step 4).
 */
export function canonicalCond(cond: Cond): string {
  if ('all' in cond) {
    return `all(${cond.all.map(canonicalCond).sort().join(',')})`;
  }
  if ('any' in cond) {
    return `any(${cond.any.map(canonicalCond).sort().join(',')})`;
  }
  if ('not' in cond) {
    return `not(${canonicalCond(cond.not)})`;
  }
  return `leaf(${cond.fact}|${cond.op}|${JSON.stringify(cond.value ?? null)})`;
}

export function canonicalRuleset(ruleset: CompiledRuleset): string {
  return ruleset.rules
    .map(
      (rule) =>
        `${rule.id}~${rule.then.decision}~${rule.then.reason}~${rule.then.freeze}~${rule.stop}~${canonicalCond(rule.when)}`,
    )
    .join('\n');
}
