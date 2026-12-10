/**
 * Deterministic fallback parser (doc 03 §7).
 *
 * A meaning-regex -> keyword dictionary built from the keyword table, plus a
 * small grammar for the conventions of §1.7. Used when the LLM fails or
 * times out, and as a cross-check in tests.
 *
 * The parser works in two steps:
 *   1. Split the condition part of the text into leaf phrases, using the
 *      grouping conventions ("both ... and ...", "either ... or ...",
 *      "all of these: ...", "any one of these: ...", "N things: ...").
 *   2. Link each leaf phrase to a keyword of the table and to an operator
 *      with a value.
 *
 * A phrase that cannot be linked becomes a missing-fact leaf: it is always
 * false, never an error (doc 03 §4).
 */

import type { Cond, Op } from '../../types.js';
import { FEATURES } from '../features/registry.js';

/* ------------------------------------------------------------------ */
/* The keyword table, as a dictionary of meanings                       */
/* ------------------------------------------------------------------ */

/**
 * A windowed family: one entry per legal window.
 */
interface WindowFamily {
  /** Prefix of the keyword, e.g. `f.out_count_` -> `f.out_count_10m`. */
  prefix: string;
  /** The legal windows. */
  windows: number[];
  /** Suffix of the keyword. */
  suffix: string;
}

const WINDOW_FAMILIES: WindowFamily[] = [
  { prefix: 'f.failed_logins_', windows: [20, 30, 45, 60], suffix: 'm' },
  { prefix: 'f.out_count_', windows: [10, 15, 20, 25, 30], suffix: 'm' },
  { prefix: 'f.out_sum_', windows: [15, 30, 60, 90], suffix: 'm' },
];

export interface PhraseEntry {
  /** The regex that matches the desk's wording. */
  pattern: RegExp;
  /** The keyword it means. */
  keyword: string;
  /** Capture group holding the window in minutes, if the family is used. */
  windowGroup?: number;
  /** The family this entry belongs to (so a captured window selects the keyword). */
  family?: WindowFamily;
  /** Higher wins when several entries match. */
  priority: number;
}

const OUT4 =
  '(?:transfers?|MFS\\s*cash-?outs?|card payments?|bill payments?|outgoing payments?)';

/** "N minutes" - the window of a phrase. */
const WINDOW = '(\\d+)\\s*minutes?';

function featureEntry(
  keyword: string,
  pattern: RegExp,
  priority = 10,
  windowGroup?: number,
  family?: WindowFamily,
): PhraseEntry {
  return { pattern, keyword, priority, windowGroup, family };
}

/**
 * The dictionary. Each entry names one keyword of the table by its meaning.
 */
export const PHRASE_TABLE: PhraseEntry[] = [
  /* --- last value / minutes since (no window) ------------------------- */
  featureEntry(
    'f.mins_since_sim_swap',
    /(?:latest|last|most recent)[^.]*?SIM\s+(?:card\s+)?(?:was\s+)?(?:swapped|replaced)/i,
    60,
  ),
  featureEntry(
    'f.mins_since_sim_swap',
    new RegExp(`SIM[^.]*?(?:swapped|replaced)[^.]*?${WINDOW}\\s*ago`, 'i'),
    60,
    1,
  ),
  featureEntry(
    'f.mins_since_device_change',
    /(?:device\s+(?:was\s+)?(?:changed|moved|switched)|(?:changed|moved|switched)\s+(?:the\s+)?(?:account|device))/i,
    60,
  ),
  featureEntry(
    'f.mins_since_fail',
    new RegExp(`failed\\s+(?:to\\s+)?log\\s*in[^.]*?${WINDOW}\\s*ago`, 'i'),
    60,
    1,
  ),
  featureEntry(
    'f.mins_since_login',
    new RegExp(`(?:logged\\s*in|successful\\s+login)[^.]*?${WINDOW}\\s*ago`, 'i'),
    60,
    1,
  ),
  featureEntry(
    'f.mins_since_reset',
    new RegExp(`(?:password\\s*(?:was\\s*)?(?:reset|changed))[^.]*?${WINDOW}\\s*ago`, 'i'),
    60,
    1,
  ),
  featureEntry(
    'f.mins_since_out',
    new RegExp(`(?:outgoing payment|sent money|made a payment|paid out)[^.]*?${WINDOW}\\s*ago`, 'i'),
    55,
    1,
  ),
  featureEntry('f.last_out_memo', /memo[^.]*?(?:latest|last)[^.]*?(?:outgoing|payment|transfer)/i, 50),
  featureEntry('f.last_memo', /memo[^.]*?(?:latest|last)[^.]*?transfer/i, 45),
  featureEntry('f.last_reset_method', /method[^.]*?(?:latest|last)[^.]*?password reset/i, 50),
  featureEntry('f.new_device', /new device/i, 50),

  /* --- failed logins --------------------------------------------------- */
  featureEntry(
    'f.failed_logins_45m',
    new RegExp(
      `failed\\s+(?:to\\s+)?log\\s*in\\s+\\d+\\s+or more times? in the\\s+${WINDOW}\\b`,
      'i',
    ),
    70,
    1,
    WINDOW_FAMILIES[0],
  ),
  featureEntry(
    'f.failed_25m',
    new RegExp(
      `failed\\s+(?:to\\s+)?log\\s*in\\s+\\d+\\s+or more times? in the\\s+25\\s*minutes?`,
      'i',
    ),
    70,
  ),
  featureEntry(
    'f.failed_logins_45m',
    new RegExp(`\\d+\\s+or more failed logins?[^.]*?in the\\s+45\\s*minutes?`, 'i'),
    65,
  ),

  /* --- outgoing payments ----------------------------------------------- */
  featureEntry(
    'f.out_count_10m',
    new RegExp(
      `(?:${OUT4})[^.]*?(?:already\\s+(?:made|sent))?[^.]*?in the\\s+${WINDOW}\\s*before this (?:one|event)`,
      'i',
    ),
    70,
    1,
    WINDOW_FAMILIES[1],
  ),
  featureEntry(
    'f.out_cnt_60m',
    new RegExp(`(?:${OUT4})[^.]*?in the\\s+60\\s*minutes?`, 'i'),
    70,
  ),
  featureEntry(
    'f.out_sum_15m',
    new RegExp(`(?:${OUT4})[^.]*?(?:total|sum|amount)[^.]*?in the\\s+${WINDOW}\\s*before this (?:one|event)`, 'i'),
    68,
    1,
    WINDOW_FAMILIES[2],
  ),
  featureEntry(
    'f.out_sum_30m_inc',
    /(?:outgoing|transfers?|payments?)[^.]*?(?:total|sum|amount)[^.]*?in the\s+30\s*minutes?[^.]*?including (?:this|the current)/i,
    72,
  ),
  featureEntry(
    'f.out_new_sum_90m',
    /(?:transfers?)[^.]*?(?:never paid|new payee)[^.]*?(?:total|sum|amount)[^.]*?in the\s+90\s*minutes?/i,
    72,
  ),

  /* --- card payments --------------------------------------------------- */
  featureEntry('f.card_cnt_5m', /card payments?[^.]*?in the\s+5\s*minutes?/i, 70),
  featureEntry('f.card_count_10m', /card payments?[^.]*?in the\s+10\s*minutes?/i, 70),
  featureEntry('f.card_txn_15m', /card payments?[^.]*?in the\s+15\s*minutes?/i, 70),
  featureEntry('f.card_30m', /card payments?[^.]*?in the\s+30\s*minutes?/i, 70),
  featureEntry('f.card_max_30m', /largest[^.]*?card payment[^.]*?in the\s+30\s*minutes?/i, 72),
  featureEntry('f.card_max_120m', /largest[^.]*?card payment[^.]*?in the\s+120\s*minutes?/i, 72),
  featureEntry('f.small_card_10m', /card payments?[^.]*?at most\s+100[^.]*?in the\s+10\s*minutes?/i, 74),

  /* --- cash-outs ------------------------------------------------------- */
  featureEntry('f.cashouts_10m', /MFS\s*cash-?outs?[^.]*?in the\s+10\s*minutes?/i, 70),
  featureEntry('f.cash_max_45m', /largest[^.]*?MFS\s*cash-?out[^.]*?in the\s+45\s*minutes?/i, 72),
  featureEntry('f.cash_count_60m', /MFS\s*cash-?outs?[^.]*?in the\s+60\s*minutes?/i, 70),
  featureEntry('f.agents_90m', /different[^.]*?agents?[^.]*?in the\s+90\s*minutes?/i, 72),

  /* --- devices --------------------------------------------------------- */
  featureEntry(
    'f.dev_big_60m',
    /(?:transfers?|MFS\s*cash-?outs?)[^.]*?at least\s+10000[^.]*?in the\s+60\s*minutes?/i,
    74,
  ),
  featureEntry('f.dev_fail_30m', /failed logins?[^.]*?in the\s+30\s*minutes?/i, 72),
  featureEntry('f.dev_people_60m', /different[^.]*?people[^.]*?in the\s+60\s*minutes?/i, 72),
  featureEntry('f.devices_60m', /different[^.]*?devices?[^.]*?in the\s+60\s*minutes?/i, 72),

  /* --- bills ------------------------------------------------------------ */
  featureEntry('f.bills_20m', /bill payments?[^.]*?in the\s+20\s*minutes?/i, 70),

  /* --- senders / payers -------------------------------------------------- */
  featureEntry('f.senders_15m', /different[^.]*?senders?[^.]*?in the\s+15\s*minutes?/i, 72),
  featureEntry('f.senders_to_cp_60m', /different[^.]*?senders?[^.]*?in the\s+60\s*minutes?/i, 72),
  featureEntry('f.cp_senders_30m', /different[^.]*?senders?[^.]*?in the\s+30\s*minutes?/i, 72),
  featureEntry('f.payers_60m', /different[^.]*?payers?[^.]*?in the\s+60\s*minutes?/i, 72),

  /* --- customer amount / transfer max ------------------------------------ */
  featureEntry('f.cust_amt_60m', /sum[^.]*?amount[^.]*?in the\s+60\s*minutes?/i, 72),
  featureEntry('f.tr_max_60m', /largest[^.]*?transfer[^.]*?in the\s+60\s*minutes?/i, 72),
];

/** Built-in facts, named by meaning. */
export const BUILTIN_PHRASES: { pattern: RegExp; keyword: string; priority: number }[] = [
  { pattern: /payee[^.]*?never paid before/i, keyword: 'counterparty.is_new', priority: 80 },
  { pattern: /never paid (?:this )?payee before/i, keyword: 'counterparty.is_new', priority: 80 },
  { pattern: /payee[^.]*?has never been paid/i, keyword: 'counterparty.is_new', priority: 80 },
  { pattern: /new payee/i, keyword: 'counterparty.is_new', priority: 75 },
  { pattern: /payee[^.]*?confirmed as a fraudster/i, keyword: 'counterparty.confirmed_fraud', priority: 80 },
  { pattern: /the amount\b/i, keyword: 'event.amount', priority: 30 },
  { pattern: /the payment amount\b/i, keyword: 'event.amount', priority: 35 },
  { pattern: /the rail\b|sent by (NPSB|BEFTN|RTGS|INTERNAL)/i, keyword: 'event.rail', priority: 60 },
  { pattern: /the memo\b/i, keyword: 'event.memo', priority: 60 },
  { pattern: /the customer's segment|elderly customers?|student customers?|salaried customers?/i, keyword: 'event.customer.segment', priority: 60 },
  { pattern: /aged 60 or more|60 or older/i, keyword: 'event.customer.age_band', priority: 60 },
];

/** Outcome words (doc 03 §4). */
export const DECISION_WORDS: { pattern: RegExp; decision: 'APPROVE' | 'HOLD' | 'DECLINE' }[] = [
  { pattern: /\bdecline it\b/i, decision: 'DECLINE' },
  { pattern: /\bhold it\b/i, decision: 'HOLD' },
  { pattern: /\bapprove it\b/i, decision: 'APPROVE' },
];

export const REASON_WORDS: { pattern: RegExp; reason: string }[] = [
  { pattern: /account takeover/i, reason: 'ACCOUNT_TAKEOVER' },
  { pattern: /mule activity/i, reason: 'MULE_ACTIVITY' },
  { pattern: /social engineering scam/i, reason: 'SOCIAL_ENGINEERING_SCAM' },
  { pattern: /card testing/i, reason: 'CARD_TESTING' },
  { pattern: /dormant reactivation/i, reason: 'DORMANT_REACTIVATION' },
  { pattern: /no fraud reason/i, reason: 'NONE' },
];

export const FREEZE_WORD = /freeze the account/i;
export const STOP_WORD = /don'?t check any further rules/i;
export const CONTINUE_WORD = /keep checking the rest/i;

/* ------------------------------------------------------------------ */
/* Comparison operators                                                 */
/* ------------------------------------------------------------------ */

export const COMPARISON_PHRASES: { pattern: RegExp; op: Op }[] = [
  { pattern: /\bis not equal to\b/i, op: 'neq' },
  { pattern: /\bis something other than\b/i, op: 'neq' },
  { pattern: /\bor more\b/i, op: 'gte' },
  { pattern: /\bat least\b/i, op: 'gte' },
  { pattern: /\bor less\b/i, op: 'lte' },
  { pattern: /\bno more than\b/i, op: 'lte' },
  { pattern: /\bmore than\b/i, op: 'gt' },
  { pattern: /\bless than\b/i, op: 'lt' },
  { pattern: /\bis missing or null\b/i, op: 'is_missing' },
  { pattern: /\bis one of\b/i, op: 'in' },
  { pattern: /\bis none of\b/i, op: 'not_in' },
  { pattern: /\bcontains any of these, ignoring case\b/i, op: 'contains_any' },
  { pattern: /\bis\b/i, op: 'eq' },
];

/* ------------------------------------------------------------------ */
/* Value parsing                                                        */
/* ------------------------------------------------------------------ */

/**
 * Parse a quoted value or a plain word/number.
 */
export function parseValue(text: string): { value: unknown; ok: boolean } {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { value: undefined, ok: false };

  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    if (end === -1) return { value: undefined, ok: false };
    return { value: trimmed.slice(1, end), ok: true };
  }
  if (/^-?\d+$/.test(trimmed)) return { value: Number.parseInt(trimmed, 10), ok: true };
  if (trimmed === 'true') return { value: true, ok: true };
  if (trimmed === 'false') return { value: false, ok: true };
  if (trimmed === 'null') return { value: null, ok: true };
  return { value: trimmed, ok: true };
}

/** The first value token of a phrase. */
function stripTail(text: string): string {
  const match = /^\s*("(?:[^"]*)"|-?\d+|true|false|null|[A-Za-z_][A-Za-z0-9_+\-]*)/.exec(text);
  if (!match) return '';
  return match[1];
}

/** A list of values: quoted strings, numbers and plain words. */
function parseList(text: string): unknown[] {
  const out: unknown[] = [];
  const quoted = /"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = quoted.exec(text)) !== null) out.push(match[1]);
  const rest = text.replace(quoted, ' ');
  const bare = /(-?\d+|true|false|null|[A-Za-z_][A-Za-z0-9_+\-]*)/g;
  let bareMatch: RegExpExecArray | null;
  while ((bareMatch = bare.exec(rest)) !== null) {
    const token = bareMatch[1];
    if (/^-?\d+$/.test(token)) out.push(Number.parseInt(token, 10));
    else if (token === 'true') out.push(true);
    else if (token === 'false') out.push(false);
    else if (token === 'null') out.push(null);
    else out.push(token);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Phrase lookup                                                        */
/* ------------------------------------------------------------------ */

/**
 * Find the keyword a phrase means.
 */
export function lookupPhrase(phrase: string): { keyword: string } | null {
  let best: { keyword: string; priority: number } | null = null;

  for (const entry of PHRASE_TABLE) {
    const match = entry.pattern.exec(phrase);
    if (!match) continue;
    if (best && entry.priority <= best.priority) continue;

    let keyword = entry.keyword;
    if (entry.family && entry.windowGroup !== undefined) {
      const raw = match[entry.windowGroup];
      const window = raw === undefined ? NaN : Number.parseInt(raw, 10);
      const candidate = keywordForWindow(entry.family, window);
      if (!candidate) continue; // an undefined window is not a fact
      keyword = candidate;
    }
    best = { keyword, priority: entry.priority };
  }

  if (!best) return null;
  return { keyword: best.keyword };
}

/**
 * Map a captured window onto the legal keyword of a family, or null when the
 * window is not defined (doc 04: the window sets are closed).
 */
export function keywordForWindow(family: WindowFamily, window: number): string | null {
  if (!Number.isFinite(window) || !family.windows.includes(window)) return null;
  const candidate = `${family.prefix}${window}${family.suffix}`;
  return FEATURES.has(candidate) ? candidate : null;
}

/* ------------------------------------------------------------------ */
/* The parser                                                           */
/* ------------------------------------------------------------------ */

export interface DeterministicResult {
  when: Cond;
  then: { decision: 'APPROVE' | 'HOLD' | 'DECLINE'; reason: string; freeze: boolean };
  stop: boolean;
}

/**
 * The deterministic fallback compiler. Never throws: a rule it cannot
 * understand becomes a never-matching rule (doc 03 §5 step 7).
 */
export function deterministicCompile(text: string): DeterministicResult {
  const outcome = parseOutcome(text);
  const structure = parseConditionStructure(text);

  return {
    when: structure.when,
    then: { decision: outcome.decision, reason: outcome.reason, freeze: outcome.freeze },
    stop: outcome.stop,
  };
}

function parseOutcome(text: string): {
  decision: 'APPROVE' | 'HOLD' | 'DECLINE';
  reason: string;
  freeze: boolean;
  stop: boolean;
} {
  let decision: 'APPROVE' | 'HOLD' | 'DECLINE' = 'APPROVE';
  for (const word of DECISION_WORDS) {
    if (word.pattern.test(text)) {
      decision = word.decision;
      break;
    }
  }
  let reason = 'NONE';
  for (const word of REASON_WORDS) {
    if (word.pattern.test(text)) {
      reason = word.reason;
      break;
    }
  }
  const freeze = FREEZE_WORD.test(text);
  const stop = STOP_WORD.test(text) ? true : CONTINUE_WORD.test(text) ? false : false;
  return { decision, reason, freeze, stop };
}

const FALSE_COND: Cond = { fact: '__uncompiled', op: 'eq', value: true };

/**
 * Parse the condition part of the text into a tree of groups and leaves.
 */
function parseConditionStructure(text: string): { when: Cond } {
  const condition = conditionPartOf(text);

  // A group marker ("both ... and ...", "either ... or ...") cuts the
  // condition into children.
  const markers = findGroupMarkers(condition);
  if (markers.length > 0) {
    const kind: 'all' | 'any' =
      /\beither\b|\bany one of these\b/i.test(condition) ? 'any' : 'all';

    const children: Cond[] = [];
    for (const span of splitByMarkers(condition, markers)) {
      children.push(parseConditionStructure(span).when);
    }
    if (children.length === 0) return { when: FALSE_COND };
    if (children.length === 1) return { when: children[0] };
    return { when: { [kind]: children } as Cond };
  }

  // No group marker: the condition may still be a list of conjuncts
  // separated by ", and" / "and" / "or".
  const parts = splitByConjunctions(condition);
  if (parts.length > 1) {
    const kind: 'all' | 'any' = /\bor\b/i.test(condition) ? 'any' : 'all';
    const children: Cond[] = [];
    for (const part of parts) {
      const child = parseConditionStructure(part);
      if (child.when !== FALSE_COND) children.push(child.when);
    }
    if (children.length === 0) return { when: FALSE_COND };
    if (children.length === 1) return { when: children[0] };
    return { when: { [kind]: children } as Cond };
  }

  const leaf = parseLeaf(condition);
  return { when: leaf ?? FALSE_COND };
}

/**
 * Split a condition into conjuncts on ", and", "and", "or".
 *
 * Only a conjunction that actually separates two complete conditions is used,
 * so a phrase like "a transfer, MFS cash-out, card payment or bill payment"
 * (a list of kinds) is not torn apart.
 */
function splitByConjunctions(condition: string): string[] {
  const parts: string[] = [];
  let start = 0;

  const commaPattern = /,\s*(and|or)\s+/gi;
  let match: RegExpExecArray | null;
  while ((match = commaPattern.exec(condition)) !== null) {
    const chunk = condition.slice(start, match.index);
    if (chunk.trim().length > 0) parts.push(chunk);
    start = match.index + match[0].length;
  }
  const tail = condition.slice(start);
  if (tail.trim().length > 0) parts.push(tail);

  // Further split each part on a bare " and " that separates two conditions
  // that each name a fact.
  const refined: string[] = [];
  for (const part of parts) {
    for (const sub of splitBareConjunctions(part)) refined.push(sub);
  }
  return refined;
}

/**
 * Split "A and B" when both sides look like a complete condition.
 */
function splitBareConjunctions(part: string): string[] {
  const pattern = /\s+and\s+/gi;
  const candidates: { index: number; length: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(part)) !== null) {
    candidates.push({ index: match.index, length: match[0].length });
  }
  if (candidates.length === 0) return [part];

  const results: string[] = [];
  let start = 0;
  for (const candidate of candidates) {
    const left = part.slice(start, candidate.index);
    const right = part.slice(candidate.index + candidate.length);
    // Both sides must name a fact for the split to be meaningful.
    if (resolveKeyword(left) !== null && resolveKeyword(right) !== null) {
      results.push(left);
      start = candidate.index + candidate.length;
    }
  }
  const tail = part.slice(start);
  if (tail.trim().length > 0) results.push(tail);
  return results.length > 0 ? results : [part];
}

/**
 * The condition part of the text: everything before the outcome clause.
 */
function conditionPartOf(text: string): string {
  const outcomeIndex = text.search(
    /\b(?:then\s+)?(?:when\s+\w+\s+)?(?:approve|hold|decline)\s+it\b/i,
  );
  if (outcomeIndex > 0) return text.slice(0, outcomeIndex);

  // Some texts put the outcome first: "Decline it as an account takeover when
  // <condition>". Then the condition starts after "when".
  const whenIndex = text.search(/\bwhen\b/i);
  if (whenIndex > 0) {
    const before = text.slice(0, whenIndex);
    if (/\b(?:approve|hold|decline)\s+it\b/i.test(before)) {
      return text.slice(whenIndex + 'when'.length);
    }
  }
  return text;
}

interface Marker {
  /** The index of the marker in the condition text. */
  index: number;
  /** The length of the marker text. */
  length: number;
  /** Whether the marker joins with "and" or with "or". */
  joiner: 'and' | 'or';
  /** Where the condition really splits, when it differs from the marker. */
  splitAt?: number;
}

/**
 * Find the grouping markers of the condition text.
 *
 * A marker cuts the condition into children. "either X or Y" is a marker
 * whose *split point* is the "or", so it is handled specially below.
 */
function findGroupMarkers(condition: string): Marker[] {
  const markers: Marker[] = [];

  const patterns: { pattern: RegExp; joiner: 'and' | 'or' }[] = [
    { pattern: /\bboth\b/gi, joiner: 'and' },
    { pattern: /\ball of these\s*:?/gi, joiner: 'and' },
    { pattern: /\bany one of these\s*:?/gi, joiner: 'or' },
    { pattern: /\bwhen\s+\w+\s+things?\s+come\s+together\s*:?/gi, joiner: 'and' },
  ];

  for (const { pattern, joiner } of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(condition)) !== null) {
      markers.push({ index: match.index, length: match[0].length, joiner });
    }
  }

  // "either ... or ..." - the split point is the "or", not the "either".
  const eitherMatch = /\beither\b/i.exec(condition);
  if (eitherMatch) {
    const after = condition.slice(eitherMatch.index + eitherMatch[0].length);
    const orMatch = /\bor\b/i.exec(after);
    if (orMatch) {
      markers.push({
        index: eitherMatch.index,
        length: eitherMatch[0].length,
        joiner: 'or',
        splitAt: eitherMatch.index + eitherMatch[0].length + orMatch.index,
      });
    }
  }

  markers.sort((a, b) => a.index - b.index);
  return markers;
}

/**
 * Split the condition text at the markers.
 */
function splitByMarkers(condition: string, markers: Marker[]): string[] {
  if (markers.length === 0) return [condition];

  const spans: string[] = [];
  let start = 0;
  for (const marker of markers) {
    const splitPoint = marker.splitAt ?? marker.index;
    const from = Math.max(start, splitPoint);
    const span = condition.slice(start, from);
    if (span.trim().length > 0) spans.push(span);
    start = marker.splitAt !== undefined ? splitPoint : marker.index + marker.length;
  }
  const tail = condition.slice(start);
  if (tail.trim().length > 0) spans.push(tail);
  return spans;
}

/**
 * Parse one leaf phrase into a condition.
 *
 * The keyword is looked up in the WHOLE phrase (the window number often sits
 * inside it, e.g. "SIM was swapped 60 minutes ago"), while the comparison
 * and the value are found separately.
 */
function parseLeaf(phrase: string): Cond | null {
  let text = phrase.trim();
  let negate = false;

  if (/^it\s+is\s+not\s+the\s+case\s+that\b/i.test(text)) {
    negate = true;
    text = text.replace(/^it\s+is\s+not\s+the\s+case\s+that\s+/i, '');
  }
  if (/^not\b/i.test(text)) {
    negate = true;
    text = text.replace(/^not\s+/i, '');
  }
  text = text.replace(/^(?:that\s+|the\s+)/i, '');
  text = text.replace(/[,;]\s*$/, '');

  // The keyword comes from the whole phrase. The matched span tells us which
  // numbers belong to the fact (e.g. the "45 minutes" of a window) so they
  // are not mistaken for the comparison value.
  const link = resolveKeyword(text);
  if (link === null) return null;
  const keyword = link.keyword;
  const factSpan = link.span;

  // The comparison phrase. Prefer the most specific one.
  let op: Op | null = null;
  let valueText = '';
  let comparisonIndex = -1;
  let comparisonLength = 0;
  const ordered = [...COMPARISON_PHRASES].sort(
    (a, b) => b.pattern.source.length - a.pattern.source.length,
  );
  for (const candidate of ordered) {
    const match = candidate.pattern.exec(text);
    if (!match) continue;
    op = candidate.op;
    comparisonIndex = match.index;
    comparisonLength = match[0].length;
    valueText = text.slice(match.index + match[0].length);
    break;
  }

  if (op === null) {
    // No comparison phrase: the phrase names a fact and nothing else. Such a
    // phrase cannot be turned into a condition - it stays missing.
    return null;
  }

  let value: unknown;
  if (op === 'is_missing') {
    value = undefined;
  } else if (op === 'in' || op === 'not_in' || op === 'contains_any') {
    value = parseList(valueText);
  } else {
    value = extractComparisonValue(text, comparisonIndex, comparisonLength, factSpan);
    if (value === null) return null;
  }

  const cond: Cond = { fact: keyword, op, value };
  return negate ? { not: cond } : cond;
}

/**
 * A resolved keyword together with the span of the phrase that produced it.
 */
interface KeywordLink {
  keyword: string;
  /** The matched span of the phrase, or null when it is unknown. */
  span: { start: number; end: number } | null;
}

/**
 * Resolve the keyword of a phrase: the feature dictionary first, then the
 * built-in facts.
 */
function resolveKeyword(phrase: string): KeywordLink | null {
  let best: { keyword: string; priority: number } | null = null;
  let bestSpan: { start: number; end: number } | null = null;

  for (const entry of PHRASE_TABLE) {
    const match = entry.pattern.exec(phrase);
    if (!match) continue;
    if (best && entry.priority <= best.priority) continue;

    let keyword = entry.keyword;
    if (entry.family && entry.windowGroup !== undefined) {
      const raw = match[entry.windowGroup];
      const window = raw === undefined ? NaN : Number.parseInt(raw, 10);
      const candidate = keywordForWindow(entry.family, window);
      if (!candidate) continue; // an undefined window is not a fact
      keyword = candidate;
    }
    best = { keyword, priority: entry.priority };
    bestSpan = { start: match.index, end: match.index + match[0].length };
  }
  if (best) return { keyword: best.keyword, span: bestSpan };

  for (const entry of BUILTIN_PHRASES) {
    const match = entry.pattern.exec(phrase);
    if (!match) continue;
    if (best && entry.priority <= best.priority) continue;
    best = { keyword: entry.keyword, priority: entry.priority };
    bestSpan = { start: match.index, end: match.index + match[0].length };
  }
  if (best) return { keyword: best.keyword, span: bestSpan };

  return null;
}

/**
 * Extract the value of a comparison.
 *
 * The value is the number (or quoted string) adjacent to the comparison
 * phrase but OUTSIDE the span of the fact phrase - the numbers inside the
 * fact phrase belong to the fact (a window, for instance).
 */
function extractComparisonValue(
  text: string,
  comparisonIndex: number,
  comparisonLength: number,
  factSpan: { start: number; end: number } | null,
): unknown | null {
  const before = text.slice(0, comparisonIndex);
  const after = text.slice(comparisonIndex + comparisonLength);

  // The value after the comparison phrase: "at least 50000".
  const afterToken = stripTail(after);
  if (afterToken.length > 0 && !isWindowNumber(after, afterToken)) {
    const parsed = parseValue(afterToken);
    if (parsed.ok) return parsed.value;
  }

  // The value before the comparison phrase: "2 or more times",
  // "50000 Taka or more". Take the last number before the comparison that
  // is not part of the fact phrase.
  const beforeNumbers = numbersOutside(before, factSpan);
  if (beforeNumbers.length > 0) {
    const last = beforeNumbers[beforeNumbers.length - 1];
    return Number.parseInt(last, 10);
  }

  return null;
}

/**
 * True when a token is a window number ("45 minutes") rather than the
 * comparison value.
 */
function isWindowNumber(text: string, token: string): boolean {
  const index = text.indexOf(token);
  if (index === -1) return false;
  const tail = text.slice(index + token.length, index + token.length + 12);
  return /^\s*minutes?\b/i.test(tail);
}

/**
 * The numbers of a text that lie outside a span.
 */
function numbersOutside(text: string, span: { start: number; end: number } | null): string[] {
  const out: string[] = [];
  const pattern = /-?\d+/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (span && match.index >= span.start && match.index < span.end) continue;
    out.push(match[0]);
  }
  return out;
}
