/**
 * Rule compiler tests (doc 03 §8, doc 05 §2 "compiler" row).
 *
 * The compiler must:
 *   - compile Night 0's two rulesets to the documented rules;
 *   - round-trip generated rules (English -> compiled) with high accuracy;
 *   - never return 422: a broken rule becomes a never-matching rule;
 *   - cache by text hash;
 *   - keep unknown facts as missing-fact leaves.
 */

import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compileRuleset } from '../src/rules/compiler/index.js';
import { callLlm } from '../src/rules/compiler/llm.js';
import { deterministicCompile } from '../src/rules/compiler/deterministic.js';
import { canonicalCond } from '../src/rules/compiler/types.js';
import { generateRule, renderCond } from '../scripts/gen-rule-texts.js';
import type { Cond } from '../src/types.js';
import { config } from '../src/config/assumptions.js';

const NIGHT_0 = resolve('kit/reference/Night_Watch_Night_0.json');

interface NightFile {
  deliveries: { event: { seq: number; rules?: unknown; config?: { rules?: unknown } } }[];
}

function rulesetsOfNight(): { version: string; rules: { id: string; priority: number; enabled: boolean; text: string }[] }[] {
  const night = JSON.parse(readFileSync(NIGHT_0, 'utf8')) as NightFile;
  const out: { version: string; rules: { id: string; priority: number; enabled: boolean; text: string }[] }[] = [];
  for (const delivery of night.deliveries) {
    const rules = delivery.event.rules ?? delivery.event.config?.rules;
    if (!rules) continue;
    const typed = rules as { version: string; rules: { id: string; priority: number; enabled: boolean; text: string }[] };
    if (!out.some((entry) => entry.version === typed.version)) out.push(typed);
  }
  return out;
}

describe('rule compiler', () => {
  it('sends Gemini requests with the configured model and API key header', async () => {
    const oldProvider = config.compilerProvider;
    const oldModel = config.compilerModel;
    const oldKey = config.geminiApiKey;
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"when":{"fact":"event.amount","op":"gte","value":5}}' }] } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    try {
      config.compilerProvider = 'gemini';
      config.compilerModel = 'gemini-test-model';
      config.geminiApiKey = 'test-key-not-a-real-credential';

      const result = await callLlm('test rule', 1000, 'primary');
      expect(result).toEqual({ when: { fact: 'event.amount', op: 'gte', value: 5 } });
      expect(fetch).toHaveBeenCalledOnce();
      const [url, init] = fetch.mock.calls[0];
      expect(url).toBe(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-test-model:generateContent',
      );
      expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe(
        'test-key-not-a-real-credential',
      );
      expect(JSON.parse(String(init?.body))).toMatchObject({
        generationConfig: { temperature: 0, responseMimeType: 'application/json' },
      });
    } finally {
      config.compilerProvider = oldProvider;
      config.compilerModel = oldModel;
      config.geminiApiKey = oldKey;
      fetch.mockRestore();
    }
  });

  it('compiles Night 0 R-1 to the documented rules', async () => {
    const [r1] = rulesetsOfNight();
    expect(r1).toBeDefined();

    const compiled = await compileRuleset(r1);
    const rule = compiled.ruleset.rules.find((entry) => entry.id === 'R-ATO-02');
    expect(rule).toBeDefined();
    expect(rule!.then.decision).toBe('DECLINE');
    expect(rule!.then.reason).toBe('ACCOUNT_TAKEOVER');
    expect(rule!.then.freeze).toBe(true);
    expect(rule!.stop).toBe(true);

    const when = rule!.when as Cond;
    expect('all' in when).toBe(true);
    const all = (when as { all: Cond[] }).all;
    expect(all).toHaveLength(3);
    expect(all[0]).toEqual({ fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 });
    expect(all[1]).toEqual({ fact: 'counterparty.is_new', op: 'eq', value: true });
    // The third condition is a nested "either ... or" group.
    expect('any' in all[2]).toBe(true);
    const any = (all[2] as { any: Cond[] }).any;
    expect(any).toHaveLength(2);
    expect(any[0]).toEqual({ fact: 'event.amount', op: 'gte', value: 50000 });
    expect(any[1]).toEqual({ fact: 'f.out_count_10m', op: 'gte', value: 1 });
  });

  it('compiles Night 0 R-2 to the documented rules', async () => {
    const rulesets = rulesetsOfNight();
    const r2 = rulesets.find((entry) => entry.version === 'R-2');
    expect(r2).toBeDefined();

    const compiled = await compileRuleset(r2!);

    const ato02 = compiled.ruleset.rules.find((entry) => entry.id === 'R-ATO-02');
    expect(ato02).toBeDefined();
    const when02 = ato02!.when as Cond;
    expect('all' in when02).toBe(true);
    const all02 = (when02 as { all: Cond[] }).all;
    expect(all02).toHaveLength(3);
    expect(all02[0]).toEqual({ fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 });
    expect(all02[1]).toEqual({ fact: 'counterparty.is_new', op: 'eq', value: true });
    expect('any' in all02[2]).toBe(true);

    const ato03 = compiled.ruleset.rules.find((entry) => entry.id === 'R-ATO-03');
    expect(ato03).toBeDefined();
    expect(ato03!.then.decision).toBe('HOLD');
    expect(ato03!.then.reason).toBe('ACCOUNT_TAKEOVER');
    expect(ato03!.then.freeze).toBe(false);
    expect(ato03!.stop).toBe(false);

    const when03 = ato03!.when as Cond;
    expect('all' in when03).toBe(true);
    const all03 = (when03 as { all: Cond[] }).all;
    expect(all03).toHaveLength(2);
    expect(all03[0]).toEqual({ fact: 'f.failed_logins_45m', op: 'gte', value: 2 });
    expect(all03[1]).toEqual({ fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 });
  });

  it('compiles the deterministic fallback to the same structures', () => {
    const r2 = rulesetsOfNight().find((entry) => entry.version === 'R-2');
    const ato03 = r2!.rules.find((rule) => rule.id === 'R-ATO-03')!;
    const compiled = deterministicCompile(ato03.text);
    expect(compiled.then.decision).toBe('HOLD');
    expect(compiled.then.reason).toBe('ACCOUNT_TAKEOVER');
    expect(compiled.stop).toBe(false);
    const when = compiled.when as Cond;
    expect('all' in when).toBe(true);
  });

  it('never throws and never produces a 422 for a broken rule', async () => {
    const compiled = await compileRuleset({
      version: 'R-BROKEN',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{ id: 'R-BROKEN', priority: 10, enabled: true, text: 'gibberish that means nothing at all' }],
    });
    expect(compiled.ruleset.rules).toHaveLength(1);
    const rule = compiled.ruleset.rules[0];
    // The rule must never match.
    expect(rule.when.fact).toBe('__never_matches__');
    expect(rule.then.decision).toBe('APPROVE');
  });

  it('keeps an unknown fact as a missing-fact leaf', async () => {
    const compiled = await compileRuleset({
      version: 'R-UNKNOWN',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-UNKNOWN',
          priority: 10,
          enabled: true,
          text: 'Decline it as mule activity when the number of dragon sightings in the last 3 minutes is at least 1.',
        },
      ],
    });
    const rule = compiled.ruleset.rules[0];
    expect(rule.when.fact).toBeTruthy();
    expect(rule.when.fact).not.toBe('__never_matches__');
  });

  it('caches a compiled rule by its text hash', async () => {
    const ruleset = {
      version: 'R-CACHE',
      default: { decision: 'APPROVE' as const, reason: 'NONE' as const },
      rules: [
        {
          id: 'R-CACHE',
          priority: 10,
          enabled: true,
          text: 'Decline it as account takeover when the amount is at least 7000 Taka.',
        },
      ],
    };
    const first = await compileRuleset(ruleset);
    const second = await compileRuleset(ruleset);
    expect(second.diagnostics.source).toBe('cache');
    expect(canonicalCond(first.ruleset.rules[0].when)).toBe(
      canonicalCond(second.ruleset.rules[0].when),
    );
  });

  it('round-trips generated rules with at least 99% accuracy', () => {
    let seed = 12345;
    const random = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    let total = 0;
    let correct = 0;
    const failures: string[] = [];

    for (let index = 0; index < 200; index++) {
      const generated = generateRule(random);
      if (!generated) continue;
      total++;

      const compiled = deterministicCompile(generated.text);
      const when = compiled.when as Cond;

      // The rendered text of the compiled rule must read back the same leaf.
      const rendered = renderCond(when);
      if (canonicalCond(when) === canonicalCond(generated.when)) {
        correct++;
      } else {
        failures.push(
          `${generated.text}\n    -> ${JSON.stringify(when)}${rendered ? ` (rendered: ${rendered})` : ''}`,
        );
      }
    }

    const accuracy = total === 0 ? 0 : correct / total;
    expect(total).toBeGreaterThan(100);
    expect(accuracy, `failures:\n${failures.slice(0, 10).join('\n')}`).toBeGreaterThanOrEqual(0.99);
  });
});
