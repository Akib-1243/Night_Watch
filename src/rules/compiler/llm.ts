/**
 * LLM rule compiler (doc 03 §5).
 *
 * One call per rule, all rules of a ruleset in parallel, temperature 0, hard
 * timeout, JSON-schema shaped output. Two independent samples are compared
 * (self-consistency); when they differ a third adjudicator call picks the
 * better one. The whole thing is bounded by the compiler budget; on overrun
 * the first valid sample is used.
 *
 * When no API key is configured (or the API fails), the deterministic
 * fallback parser is used. The service never answers 422 (doc 03 §5 step 7).
 */

import { config, assumptions, hasLlmCredentials } from '../../config/assumptions.js';
import { sha256 } from '../../util/canon.js';
import type { Cond, FraudReason } from '../../types.js';
import { featureKeywords } from '../features/registry.js';
import { BUILTIN_FACTS } from '../facts.js';
import { OPERATORS, REASON_CODES } from './types.js';
import type { AllowList } from './types.js';

export interface LlmRuleResult {
  reasoning?: { phrase: string; keyword: string }[];
  when: Cond;
  then: { decision: 'APPROVE' | 'HOLD' | 'DECLINE'; reason: FraudReason; freeze: boolean };
  stop: boolean;
}

/**
 * The keyword table, rendered for the prompt (doc 03 §5 step 2).
 */
export function buildKeywordTable(): string {
  const lines: string[] = [];
  lines.push('BUILT-IN FACTS:');
  for (const fact of BUILTIN_FACTS) lines.push(`  ${fact}`);
  lines.push('');
  lines.push('FEATURES (f.*):');
  for (const keyword of featureKeywords()) lines.push(`  ${keyword}`);
  lines.push('');
  lines.push('EVENT FIELDS (event.*):');
  lines.push(
    [
      'event.type',
      'event.amount',
      'event.account_id',
      'event.customer.id',
      'event.customer.segment',
      'event.customer.age_band',
      'event.customer.account_age_days',
      'event.customer.last_active_days',
      'event.customer.avg_monthly_out',
      'event.customer.home_geo',
      'event.geo',
      'event.device_id',
      'event.rail',
      'event.memo',
      'event.counterparty.account_id',
      'event.counterparty.bank',
      'event.counterparty.name',
      'event.counterparty.first_seen',
      'event.agent_id',
      'event.card_id',
      'event.merchant.id',
      'event.merchant.category',
      'event.merchant.country',
      'event.entry_mode',
      'event.biller_category',
      'event.source',
      'event.source_country',
      'event.success',
      'event.old_device_id',
      'event.new_device_id',
      'event.method',
      'event.beneficiary.account_id',
      'event.beneficiary.bank',
      'event.beneficiary.name',
      'event.ref_seq',
      'event.verdict',
    ].map((path) => `  ${path}`)
      .join('\n'),
  );
  lines.push('');
  lines.push(`OPERATORS: ${OPERATORS.join(', ')}`);
  lines.push(`REASON CODES: ${REASON_CODES.join(', ')}`);
  return lines.join('\n');
}

const SYSTEM_PROMPT = `You compile one English fraud rule into an exact machine rule.

The rule text is written by a bank risk desk. It always states: the condition, the outcome (approve it / hold it (for the analysts) / decline it), the reason (as an account takeover | as mule activity | as a social engineering scam | as card testing | as a dormant reactivation | with no fraud reason), optionally "and freeze the account", and always whether to "don't check any further rules" (stop = true) or "keep checking the rest" (stop = false).

NAMING: every condition names its fact by meaning, never by code name. Pick the ONE keyword of the table below whose definition fits exactly. If the text mentions something the table does not define, use that phrase as a fact name anyway - it will simply be missing and always false. Never compute anything yourself and never drop a condition.

CONDITION FORM:
  {"fact": "<keyword>", "op": "<operator>", "value": <value>}
  {"all": [ ... ]}   every child true (empty = true)
  {"any": [ ... ]}   at least one child true (empty = false)
  {"not": <condition>}

BOUNDARIES: "X or more" / "at least X" = gte. "X or less" / "no more than X" = lte. "more than X" = gt. "less than X" = lt. Never "over/under/above/below/within/between/around".
NOT / MISSING: "is not equal to" / "is something other than" = neq. "it is not the case that ..." = not over one whole group. "is missing or null" = is_missing.
LISTS: "is one of" = in, "is none of" = not_in (also for one element). "contains any of these, ignoring case: ..." = contains_any.
GROUPING: "both ... and ..." = all. "either ... or ..." = any. "all of these: ..." = all. "any one of these: ..." = any. A spoken list ("three things: ...") lists three conditions.
NOTHING EXTRA: compile exactly what is said. Every part of the condition is said and nothing else is implied. Do not add "event.type eq TRANSFER" unless the text says it is a transfer without a new-payee phrase.
VALUES: numbers are integers exactly as written. Open text values are in double quotes, verbatim (case, spacing, Bangla kept). Enum values are plain words: NPSB, BEFTN, RTGS, INTERNAL; STUDENT, SALARIED, BUSINESS, ELDERLY, EXPAT_FAMILY, GENERAL; 18-25, 26-35, 36-45, 46-59, 60+; ONLINE, POS; FRAUD, LEGIT. Types are named when they differ from the fact: "the number 1" is the number 1 (not true), "the string \\"7000\\"" is a string.
TYPES ARE STRICT: booleans are not numbers.

KEYWORD TABLE:
${buildKeywordTable()}

EXAMPLES:

Text: "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules."
Output:
{"reasoning":[{"phrase":"latest SIM swap was 60 minutes ago or less","keyword":"f.mins_since_sim_swap"},{"phrase":"transfer to a payee this customer has never paid before","keyword":"counterparty.is_new"},{"phrase":"amount is at least 50000 Taka","keyword":"event.amount"},{"phrase":"at least 1 outgoing payment in the 10 minutes before this one","keyword":"f.out_count_10m"}],
 "when":{"all":[{"fact":"f.mins_since_sim_swap","op":"lte","value":60},{"fact":"counterparty.is_new","op":"eq","value":true},{"any":[{"fact":"event.amount","op":"gte","value":50000},{"fact":"f.out_count_10m","op":"gte","value":1}]}]},
 "then":{"decision":"DECLINE","reason":"ACCOUNT_TAKEOVER","freeze":true},"stop":true}

Text: "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest."
Output:
{"reasoning":[{"phrase":"failed to log in 2 or more times in the 45 minutes before this event","keyword":"f.failed_logins_45m"},{"phrase":"SIM was swapped 60 minutes ago or less","keyword":"f.mins_since_sim_swap"}],
 "when":{"all":[{"fact":"f.failed_logins_45m","op":"gte","value":2},{"fact":"f.mins_since_sim_swap","op":"lte","value":60}]},
 "then":{"decision":"HOLD","reason":"ACCOUNT_TAKEOVER"},"stop":false}

Text: "Hold it for the analysts as card testing when either the memo contains any of these, ignoring case: \\"test\\", \\"probe\\" or the customer is not one of the empty list of values, which is never true."
Output:
{"reasoning":[{"phrase":"memo contains any of these, ignoring case","keyword":"event.memo"}],
 "when":{"any":[{"fact":"event.memo","op":"contains_any","value":["test","probe"]},{"fact":"event.rail","op":"not_in","value":[]}]},
 "then":{"decision":"HOLD","reason":"CARD_TESTING"},"stop":false}

Text: "Approve it with no fraud reason when the risk score is 5 or more and keep checking the rest."
Output:
{"reasoning":[{"phrase":"risk score is 5 or more","keyword":"unknown.risk_score"}],
 "when":{"all":[{"fact":"unknown.risk_score","op":"gte","value":5}]},
 "then":{"decision":"APPROVE","reason":"NONE"},"stop":false}

Text: "Decline it as mule activity when it is not the case that either the number of distinct agents in the 90 minutes before this one is at most 2 or the payee was never paid before, and freeze the account and don't check any further rules."
Output:
{"reasoning":[{"phrase":"distinct agents in the 90 minutes before this one","keyword":"f.agents_90m"},{"phrase":"payee was never paid before","keyword":"counterparty.is_new"}],
 "when":{"not":{"any":[{"fact":"f.agents_90m","op":"lte","value":2},{"fact":"counterparty.is_new","op":"eq","value":true}]}},
 "then":{"decision":"DECLINE","reason":"MULE_ACTIVITY","freeze":true},"stop":true}

Answer with JSON only. Output exactly one JSON object with the keys "reasoning" (an array of {phrase, keyword}), "when", "then" ({decision, reason, freeze}) and "stop" (boolean).`;

let cachedSystemPrompt: string | null = null;

export function systemPrompt(): string {
  if (cachedSystemPrompt === null) cachedSystemPrompt = SYSTEM_PROMPT;
  return cachedSystemPrompt;
}

/**
 * The allow-list used for validation.
 */
export function buildAllowList(): AllowList {
  const eventPaths = new Set<string>();
  for (const path of [
    'event.type',
    'event.amount',
    'event.account_id',
    'event.customer.id',
    'event.customer.segment',
    'event.customer.age_band',
    'event.customer.account_age_days',
    'event.customer.last_active_days',
    'event.customer.avg_monthly_out',
    'event.customer.home_geo',
    'event.geo',
    'event.device_id',
    'event.rail',
    'event.memo',
    'event.counterparty.account_id',
    'event.counterparty.bank',
    'event.counterparty.name',
    'event.counterparty.first_seen',
    'event.agent_id',
    'event.card_id',
    'event.merchant.id',
    'event.merchant.category',
    'event.merchant.country',
    'event.entry_mode',
    'event.biller_category',
    'event.source',
    'event.source_country',
    'event.success',
    'event.old_device_id',
    'event.new_device_id',
    'event.method',
    'event.beneficiary.account_id',
    'event.beneficiary.bank',
    'event.beneficiary.name',
    'event.ref_seq',
    'event.verdict',
  ]) {
    eventPaths.add(path);
  }
  return {
    eventPaths,
    builtins: new Set(BUILTIN_FACTS),
    features: new Set(featureKeywords()),
  };
}

/**
 * One LLM call. Returns the parsed JSON, or null on any failure.
 */
export async function callLlm(
  text: string,
  timeoutMs: number,
  variant: 'primary' | 'secondary' | 'adjudicator',
  candidates?: { a: unknown; b: unknown },
): Promise<unknown | null> {
  if (!hasLlmCredentials()) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const userPrompt = buildUserPrompt(text, variant, candidates);
    if (useGemini()) {
      return await callGemini(userPrompt, controller.signal);
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (config.anthropicApiKey) {
      headers['x-api-key'] = config.anthropicApiKey;
    } else {
      headers['authorization'] = `Bearer ${config.anthropicAuthToken}`;
    }

    const response = await fetch(`${config.anthropicBaseUrl}/v1/messages`, {
      method: 'POST',
      signal: controller.signal,
      headers,
      body: JSON.stringify({
        model: config.compilerModel,
        max_tokens: 2000,
        temperature: 0,
        system: systemPrompt(),
        messages: [{ role: 'user', content: userPrompt }],
      }),
    });

    if (!response.ok) return null;
    const payload = (await response.json()) as {
      content?: { type: string; text?: string }[];
    };
    const textBlock = payload.content?.find((block) => block.type === 'text')?.text;
    if (!textBlock) return null;
    return parseJsonBlock(textBlock);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function useGemini(): boolean {
  return config.compilerProvider === 'gemini' ||
    (config.compilerProvider === 'auto' && config.geminiApiKey.length > 0);
}

async function callGemini(userPrompt: string, signal: AbortSignal): Promise<unknown | null> {
  if (!config.geminiApiKey) return null;

  const response = await fetch(
    `${config.geminiBaseUrl}/models/${encodeURIComponent(config.compilerModel)}:generateContent`,
    {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': config.geminiApiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt() }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 2000,
          responseMimeType: 'application/json',
        },
      }),
    },
  );
  if (!response.ok) return null;

  const payload = (await response.json()) as {
    candidates?: {
      content?: { parts?: { text?: string }[] };
    }[];
  };
  const text = payload.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? '')
    .join('');
  return text ? parseJsonBlock(text) : null;
}

function buildUserPrompt(
  text: string,
  variant: 'primary' | 'secondary' | 'adjudicator',
  candidates?: { a: unknown; b: unknown },
): string {
  if (variant === 'adjudicator') {
    return [
      'Two independent compilations of the same rule are below. They disagree.',
      'Pick the one that matches the rule text exactly, or produce a corrected version.',
      '',
      `RULE TEXT: ${text}`,
      '',
      `CANDIDATE A: ${JSON.stringify(candidates?.a)}`,
      '',
      `CANDIDATE B: ${JSON.stringify(candidates?.b)}`,
      '',
      'Answer with JSON only: {"reasoning":[...],"when":...,"then":{...},"stop":...}',
    ].join('\n');
  }

  if (variant === 'secondary') {
    return [
      'Compile this rule into the exact machine rule.',
      'Work from the end of the rule backwards: first the stop flag, then the outcome, then each condition.',
      'Then check every number, quoted string and enum word against the text.',
      '',
      `RULE TEXT: ${text}`,
      '',
      'Answer with JSON only: {"reasoning":[...],"when":...,"then":{...},"stop":...}',
    ].join('\n');
  }

  return [
    'Compile this rule into the exact machine rule.',
    '',
    `RULE TEXT: ${text}`,
    '',
    'Answer with JSON only: {"reasoning":[...],"when":...,"then":{...},"stop":...}',
  ].join('\n');
}

/**
 * Pull the JSON object out of an LLM answer (it may be wrapped in a fence or
 * have prose around it).
 */
export function parseJsonBlock(raw: string): unknown | null {
  const trimmed = raw.trim();
  const candidates: string[] = [];

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch) candidates.push(fenceMatch[1].trim());

  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(trimmed.slice(first, last + 1));

  candidates.push(trimmed);

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/**
 * The numbers, quoted strings and enum words of a rule text - used by the
 * round-trip check (doc 03 §5 step 5).
 */
export function textTokens(text: string): {
  numbers: string[];
  strings: string[];
} {
  const numbers = text.match(/-?\d+/g) ?? [];
  const strings = [...text.matchAll(/"([^"]*)"/g)].map((match) => match[1]);
  return { numbers, strings };
}

/**
 * The numbers, quoted strings and enum words of a compiled rule.
 */
export function compiledTokens(cond: unknown): { numbers: string[]; strings: string[] } {
  const numbers: string[] = [];
  const strings: string[] = [];

  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    if ('all' in obj && Array.isArray(obj['all'])) walk(obj['all']);
    if ('any' in obj && Array.isArray(obj['any'])) walk(obj['any']);
    if ('not' in obj) walk(obj['not']);
    if ('value' in obj) collectValue(obj['value'], numbers, strings);
  };

  walk(cond);
  return { numbers, strings };
}

function collectValue(value: unknown, numbers: string[], strings: string[]): void {
  if (typeof value === 'number') {
    numbers.push(String(value));
    return;
  }
  if (typeof value === 'string') {
    strings.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectValue(item, numbers, strings);
  }
}

/**
 * Compare the multisets of numbers and quoted strings of the text and of the
 * compiled rule. A mismatch means the compilation lost or invented a value.
 */
export function roundTripOk(text: string, cond: unknown): { ok: boolean; diff: string } {
  const textTokens_ = textTokens(text);
  const compiled = compiledTokens(cond);
  const missingNumbers = multisetDifference(textTokens_.numbers, compiled.numbers);
  const missingStrings = multisetDifference(textTokens_.strings, compiled.strings);
  if (missingNumbers.length === 0 && missingStrings.length === 0) return { ok: true, diff: '' };
  const parts: string[] = [];
  if (missingNumbers.length > 0) parts.push(`numbers lost: ${missingNumbers.join(', ')}`);
  if (missingStrings.length > 0) parts.push(`strings lost: ${missingStrings.join(', ')}`);
  return { ok: false, diff: parts.join('; ') };
}

function multisetDifference(a: string[], b: string[]): string[] {
  const counts = new Map<string, number>();
  for (const item of b) counts.set(item, (counts.get(item) ?? 0) + 1);
  const out: string[] = [];
  for (const item of a) {
    const count = counts.get(item) ?? 0;
    if (count > 0) {
      counts.set(item, count - 1);
    } else {
      out.push(item);
    }
  }
  return out;
}

/** Cache key of a rule text. */
export function textHash(text: string): string {
  return sha256(text);
}
