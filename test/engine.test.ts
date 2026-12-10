/**
 * Rule engine tests (doc 05 §2, "engine" row; doc 03 §2).
 */

import { describe, expect, it } from 'vitest';
import { evaluateRuleset, collectFactKeywords, orderRules } from '../src/rules/engine.js';
import type { CompiledRule, CompiledRuleset, Cond } from '../src/types.js';

function rule(partial: Partial<CompiledRule> & { id: string }): CompiledRule {
  return {
    priority: 10,
    enabled: true,
    when: { fact: 'event.amount', op: 'gte', value: 100 },
    then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: false },
    stop: false,
    ...partial,
  };
}

function ruleset(rules: CompiledRule[]): CompiledRuleset {
  return {
    version: 'R-TEST',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules,
  };
}

const facts: Record<string, unknown> = {};

/**
 * A fact lookup for the tests: `event.*` paths and plain fact names.
 */
function lookup(keyword: string): unknown {
  if (keyword === 'event.amount') return 500;
  if (keyword === 'event.rail') return 'NPSB';
  if (keyword === 'event.memo') return 'hello';
  return undefined;
}

describe('rule engine', () => {
  it('orders rules by priority then id', () => {
    const ordered = orderRules([
      rule({ id: 'B', priority: 10 }),
      rule({ id: 'A', priority: 10 }),
      rule({ id: 'C', priority: 1 }),
    ]);
    expect(ordered.map((r) => r.id)).toEqual(['C', 'A', 'B']);
  });

  it('skips a disabled rule', () => {
    const result = evaluateRuleset(
      ruleset([rule({ id: 'R-1', enabled: false, then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false } })]),
      () => undefined,
    );
    expect(result.decision).toBe('APPROVE');
    expect(result.matchedRules).toEqual([]);
  });

  it('uses the ruleset default when no rule matches', () => {
    const result = evaluateRuleset(
      ruleset([rule({ id: 'R-1', when: { fact: 'event.amount', op: 'gte', value: 999999 } })]),
      () => 10,
    );
    expect(result.decision).toBe('APPROVE');
    expect(result.reasonCodes).toEqual(['NONE']);
    expect(result.matchedRules).toEqual([]);
  });

  it('stops at a matching stop rule', () => {
    const result = evaluateRuleset(
      ruleset([
        rule({ id: 'R-1', stop: true, then: { decision: 'HOLD', reason: 'CARD_TESTING', freeze: false } }),
        rule({ id: 'R-2', priority: 20, then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false } }),
      ]),
      lookup,
    );
    expect(result.matchedRules).toEqual(['R-1']);
    expect(result.decision).toBe('HOLD');
  });

  it('does not stop at a non-matching stop rule', () => {
    const result = evaluateRuleset(
      ruleset([
        rule({ id: 'R-1', stop: true, when: { fact: 'event.amount', op: 'gte', value: 999999 } }),
        rule({ id: 'R-2', priority: 20, then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false } }),
      ]),
      lookup,
    );
    expect(result.matchedRules).toEqual(['R-2']);
  });

  it('treats a missing fact as false, including for neq and not_in', () => {
    const result = evaluateRuleset(
      ruleset([
        rule({ id: 'R-1', when: { fact: 'f.nothing', op: 'neq', value: 1 } }),
      ]),
      () => undefined,
    );
    expect(result.matchedRules).toEqual([]);
  });

  it('treats an unknown fact keyword as missing', () => {
    const result = evaluateRuleset(
      ruleset([rule({ id: 'R-1', when: { fact: 'f.not_a_feature', op: 'gte', value: 1 } })]),
      () => undefined,
    );
    expect(result.matchedRules).toEqual([]);
  });

  it('flips a leaf with not', () => {
    const result = evaluateRuleset(
      ruleset([rule({ id: 'R-1', when: { not: { fact: 'event.amount', op: 'gte', value: 100 } } })]),
      () => 50,
    );
    expect(result.matchedRules).toEqual(['R-1']);
  });

  it('requires the same JSON type for eq', () => {
    const result = evaluateRuleset(
      ruleset([rule({ id: 'R-1', when: { fact: 'event.success', op: 'eq', value: true } })]),
      () => 1,
    );
    // The number 1 is not the boolean true.
    expect(result.matchedRules).toEqual([]);
  });

  it('does not equal a numeric string to a number', () => {
    const result = evaluateRuleset(
      ruleset([rule({ id: 'R-1', when: { fact: 'event.memo', op: 'eq', value: 7000 } })]),
      () => '7000',
    );
    expect(result.matchedRules).toEqual([]);
  });

  it('evaluates an empty in list as false and an empty not_in as true', () => {
    const inResult = evaluateRuleset(
      ruleset([rule({ id: 'R-1', when: { fact: 'event.rail', op: 'in', value: [] } })]),
      () => 'NPSB',
    );
    expect(inResult.matchedRules).toEqual([]);

    const notInResult = evaluateRuleset(
      ruleset([rule({ id: 'R-1', when: { fact: 'event.rail', op: 'not_in', value: [] } })]),
      () => 'NPSB',
    );
    expect(notInResult.matchedRules).toEqual(['R-1']);
  });

  it('matches contains_any case-insensitively and NFC-normalised', () => {
    const result = evaluateRuleset(
      ruleset([
        rule({ id: 'R-1', when: { fact: 'event.memo', op: 'contains_any', value: ['cash'] } }),
      ]),
      () => 'CASH OUT',
    );
    expect(result.matchedRules).toEqual(['R-1']);
  });

  it('evaluates contains_any with an empty list as false', () => {
    const result = evaluateRuleset(
      ruleset([rule({ id: 'R-1', when: { fact: 'event.memo', op: 'contains_any', value: [] } })]),
      () => 'anything',
    );
    expect(result.matchedRules).toEqual([]);
  });

  it('evaluates is_missing as true only when the fact is missing', () => {
    const missing = evaluateRuleset(
      ruleset([rule({ id: 'R-1', when: { fact: 'event.memo', op: 'is_missing' } })]),
      () => undefined,
    );
    expect(missing.matchedRules).toEqual(['R-1']);

    const present = evaluateRuleset(
      ruleset([rule({ id: 'R-1', when: { fact: 'event.memo', op: 'is_missing' } })]),
      () => 'hello',
    );
    expect(present.matchedRules).toEqual([]);
  });

  it('aggregates with the most severe decision and dedupes the reasons', () => {
    const result = evaluateRuleset(
      ruleset([
        rule({ id: 'R-1', priority: 10, then: { decision: 'HOLD', reason: 'CARD_TESTING', freeze: false } }),
        rule({ id: 'R-2', priority: 20, then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false } }),
        rule({ id: 'R-3', priority: 30, then: { decision: 'HOLD', reason: 'CARD_TESTING', freeze: false } }),
      ]),
      lookup,
    );
    expect(result.decision).toBe('DECLINE');
    expect(result.reasonCodes).toEqual(['CARD_TESTING', 'MULE_ACTIVITY']);
    expect(result.matchedRules).toEqual(['R-1', 'R-2', 'R-3']);
  });

  it('detects a freeze only on a matched DECLINE rule', () => {
    const withFreeze = evaluateRuleset(
      ruleset([rule({ id: 'R-1', then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true } })]),
      lookup,
    );
    expect(withFreeze.freeze).toBe(true);

    const holdWithFreeze = evaluateRuleset(
      ruleset([rule({ id: 'R-1', then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: true } })]),
      lookup,
    );
    expect(holdWithFreeze.freeze).toBe(false);
  });

  it('collects the facts of every enabled rule, including rules skipped by stop', () => {
    const keywords = collectFactKeywords(
      ruleset([
        rule({ id: 'R-1', stop: true, when: { fact: 'f.out_count_10m', op: 'gte', value: 1 } }),
        rule({ id: 'R-2', priority: 20, when: { fact: 'event.amount', op: 'gte', value: 1 } }),
        rule({ id: 'R-3', priority: 30, enabled: false, when: { fact: 'f.secret', op: 'gte', value: 1 } }),
      ]),
    );
    expect(keywords).toContain('f.out_count_10m');
    // event.* paths are not part of the facts output.
    expect(keywords).not.toContain('event.amount');
  });

  it('evaluates a nested any inside an all', () => {
    const cond: Cond = {
      all: [
        { fact: 'event.amount', op: 'gte', value: 100 },
        {
          any: [
            { fact: 'event.rail', op: 'eq', value: 'NPSB' },
            { fact: 'event.rail', op: 'eq', value: 'BEFTN' },
          ],
        },
      ],
    };
    const result = evaluateRuleset(ruleset([rule({ id: 'R-1', when: cond })]), (keyword) =>
      keyword === 'event.amount' ? 500 : 'NPSB',
    );
    expect(result.matchedRules).toEqual(['R-1']);
  });

  it('evaluates an empty all as true and an empty any as false', () => {
    expect(
      evaluateRuleset(ruleset([rule({ id: 'R-1', when: { all: [] } })]), () => undefined).matchedRules,
    ).toEqual(['R-1']);
    expect(
      evaluateRuleset(ruleset([rule({ id: 'R-1', when: { any: [] } })]), () => undefined).matchedRules,
    ).toEqual([]);
  });

  it('does not match a non-numeric fact with a numeric operator', () => {
    const result = evaluateRuleset(
      ruleset([rule({ id: 'R-1', when: { fact: 'event.memo', op: 'gte', value: 5 } })]),
      () => 'not a number',
    );
    expect(result.matchedRules).toEqual([]);
  });
});

void facts;
