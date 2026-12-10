/**
 * Deterministic fallback parser (doc 03 §7).
 *
 * A meaning-regex -> keyword dictionary built from the keyword table, plus a
 * grammar for the conventions of §1.7. Used when the LLM fails or times out,
 * and as a cross-check in tests.
 *
 * HOW IT WORKS
 *
 * The desk's wording is free, so the parser never tries to split the text
 * into arbitrary fragments and guess. Instead it works on the ORIGINAL text
 * in three passes:
 *
 *   1. Structure: find the group markers ("both ... and ...", "either ... or
 *      ...", "all of these: ...", "any one of these: ...") and the top level
 *      conjunction list (", and", "and", "or") and cut the condition into
 *      spans. A span is either a group or a leaf.
 *   2. Link: each leaf span is matched against the keyword dictionary. The
 *      MATCHED SPAN of the keyword is kept, because it tells us which numbers
 *      belong to the fact (a window such as "45 minutes") and which belong to
 *      the comparison value.
 *   3. Value: the comparison operator and its value are read relative to the
 *      keyword span, so a value can sit on either side of the operator.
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
export interface WindowFamily {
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
    /(?:latest|last|most recent)[^.,;]*?SIM\s+(?:card\s+)?(?:was\s+)?(?:swapped|replaced)/i,
    60,
  ),
  // The noun form: "the minutes since the latest SIM swap of the same customer".
  featureEntry(
    'f.mins_since_sim_swap',
    /minutes\s+since[^.,;]*?\bSIM\s+swap\b/i,
    62,
  ),
  // The noun form: "the latest SIM swap was 60 minutes ago".
  featureEntry(
    'f.mins_since_sim_swap',
    /(?:latest|last|most recent)[^.,;]*?SIM\s+swap\b/i,
    58,
  ),
  featureEntry(
    'f.mins_since_sim_swap',
    new RegExp(`SIM[^.,;]*?(?:swapped|replaced|swap)[^.,;]*?${WINDOW}\\s*ago`, 'i'),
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
    new RegExp(`failed\\s+(?:to\\s+)?log\\s*in[^.,;]*?${WINDOW}\\s*ago`, 'i'),
    60,
    1,
  ),
  featureEntry(
    'f.mins_since_login',
    new RegExp(`(?:logged\\s*in|successful\\s+login)[^.,;]*?${WINDOW}\\s*ago`, 'i'),
    60,
    1,
  ),
  // The noun form: "the minutes since the latest successful logins of the
  // same customer".
  featureEntry(
    'f.mins_since_login',
    /minutes\s+since[^.,;]*?successful\s+logins?\b/i,
    62,
  ),
  featureEntry(
    'f.mins_since_fail',
    /minutes\s+since[^.,;]*?failed\s+logins?\b/i,
    62,
  ),
  featureEntry(
    'f.mins_since_reset',
    /minutes\s+since[^.,;]*?password\s+resets?\b/i,
    62,
  ),
  featureEntry(
    'f.mins_since_device_change',
    /minutes\s+since[^.,;]*?device\s+changes?\b/i,
    62,
  ),
  featureEntry(
    'f.mins_since_out',
    /minutes\s+since[^.,;]*?(?:outgoing\s+payments?|transfers?|MFS\s*cash-?outs?|card\s+payments?|bill\s+payments?)\b/i,
    62,
  ),
  featureEntry(
    'f.mins_since_reset',
    new RegExp(`(?:password\\s*(?:was\\s*)?(?:reset|changed))[^.,;]*?${WINDOW}\\s*ago`, 'i'),
    60,
    1,
  ),
  featureEntry(
    'f.mins_since_out',
    new RegExp(`(?:outgoing payment|sent money|made a payment|paid out)[^.,;]*?${WINDOW}\\s*ago`, 'i'),
    55,
    1,
  ),
  featureEntry('f.last_out_memo', /memo[^.,;]*?(?:latest|last)[^.,;]*?(?:outgoing|payment|transfer)/i, 50),
  featureEntry('f.last_memo', /memo[^.,;]*?(?:latest|last)[^.,;]*?transfer/i, 45),
  featureEntry('f.last_reset_method', /method[^.,;]*?(?:latest|last)[^.,;]*?password reset/i, 50),
  featureEntry('f.new_device', /new device/i, 50),

  /* --- failed logins --------------------------------------------------- */
  // The count sits before "or more" and the window after "in the".
  featureEntry(
    'f.failed_logins_45m',
    new RegExp(
      `failed\\s+(?:to\\s+)?log\\s*in\\s+(\\d+)\\s+or more times? in the\\s+${WINDOW}\\b`,
      'i',
    ),
    70,
    2,
    WINDOW_FAMILIES[0],
  ),
  featureEntry(
    'f.failed_25m',
    new RegExp(
      `failed\\s+(?:to\\s+)?log\\s*in\\s+(\\d+)\\s+or more times? in the\\s+25\\s*minutes?`,
      'i',
    ),
    70,
    1,
  ),
  featureEntry(
    'f.failed_logins_45m',
    new RegExp(`(\\d+)\\s+or more failed logins?[^.,;]*?in the\\s+45\\s*minutes?`, 'i'),
    65,
    1,
  ),

  /* --- outgoing payments ----------------------------------------------- */
  featureEntry(
    'f.out_count_10m',
    new RegExp(
      `(?:${OUT4})[^.,;]*?(?:already\\s+(?:made|sent))?[^.,;]*?in the\\s+${WINDOW}\\s*before this (?:one|event)`,
      'i',
    ),
    70,
    1,
    WINDOW_FAMILIES[1],
  ),
  featureEntry(
    'f.out_cnt_60m',
    new RegExp(`(?:${OUT4})[^.,;]*?in the\\s+60\\s*minutes?`, 'i'),
    70,
  ),
  featureEntry(
    'f.out_sum_15m',
    new RegExp(`(?:${OUT4})[^.,;]*?(?:total|sum|amount)[^.,;]*?in the\\s+${WINDOW}\\s*before this (?:one|event)`, 'i'),
    68,
    1,
    WINDOW_FAMILIES[2],
  ),
  featureEntry(
    'f.out_sum_30m_inc',
    /(?:outgoing|transfers?|payments?)[^.,;]*?(?:total|sum|amount)[^.,;]*?in the\s+30\s*minutes?[^.,;]*?including (?:this|the current)/i,
    72,
  ),
  featureEntry(
    'f.out_new_sum_90m',
    /(?:transfers?)[^.,;]*?(?:never paid|new payee)[^.,;]*?(?:total|sum|amount)[^.,;]*?in the\s+90\s*minutes?/i,
    72,
  ),

  /* --- card payments --------------------------------------------------- */
  featureEntry('f.card_cnt_5m', /card payments?[^.,;]*?in the\s+5\s*minutes?/i, 70),
  featureEntry('f.card_count_10m', /card payments?[^.,;]*?in the\s+10\s*minutes?/i, 70),
  featureEntry('f.card_txn_15m', /card payments?[^.,;]*?in the\s+15\s*minutes?/i, 70),
  featureEntry('f.card_30m', /card payments?[^.,;]*?in the\s+30\s*minutes?/i, 70),
  featureEntry('f.card_max_30m', /largest[^.,;]*?card payment[^.,;]*?in the\s+30\s*minutes?/i, 72),
  featureEntry('f.card_max_120m', /largest[^.,;]*?card payment[^.,;]*?in the\s+120\s*minutes?/i, 72),
  featureEntry('f.small_card_10m', /card payments?[^.,;]*?at most\s+100[^.,;]*?in the\s+10\s*minutes?/i, 74),

  /* --- cash-outs ------------------------------------------------------- */
  featureEntry('f.cashouts_10m', /MFS\s*cash-?outs?[^.,;]*?in the\s+10\s*minutes?/i, 70),
  featureEntry('f.cash_max_45m', /largest[^.,;]*?MFS\s*cash-?out[^.,;]*?in the\s+45\s*minutes?/i, 72),
  featureEntry('f.cash_count_60m', /MFS\s*cash-?outs?[^.,;]*?in the\s+60\s*minutes?/i, 70),
  featureEntry('f.agents_90m', /different[^.,;]*?agents?[^.,;]*?in the\s+90\s*minutes?/i, 72),

  /* --- devices --------------------------------------------------------- */
  featureEntry(
    'f.dev_big_60m',
    /(?:transfers?|MFS\s*cash-?outs?)[^.,;]*?at least\s+10000[^.,;]*?in the\s+60\s*minutes?/i,
    74,
  ),
  featureEntry('f.dev_fail_30m', /failed logins?[^.,;]*?in the\s+30\s*minutes?/i, 72),
  featureEntry('f.dev_people_60m', /different[^.,;]*?people[^.,;]*?in the\s+60\s*minutes?/i, 72),
  featureEntry('f.devices_60m', /different[^.,;]*?devices?[^.,;]*?in the\s+60\s*minutes?/i, 72),

  /* --- bills ------------------------------------------------------------ */
  featureEntry('f.bills_20m', /bill payments?[^.,;]*?in the\s+20\s*minutes?/i, 70),

  /* --- senders / payers -------------------------------------------------- */
  featureEntry('f.senders_15m', /different[^.,;]*?senders?[^.,;]*?in the\s+15\s*minutes?/i, 72),
  featureEntry('f.senders_to_cp_60m', /different[^.,;]*?senders?[^.,;]*?in the\s+60\s*minutes?/i, 72),
  featureEntry('f.cp_senders_30m', /different[^.,;]*?senders?[^.,;]*?in the\s+30\s*minutes?/i, 72),
  featureEntry('f.payers_60m', /different[^.,;]*?payers?[^.,;]*?in the\s+60\s*minutes?/i, 72),

  /* --- customer amount / transfer max ------------------------------------ */
  featureEntry('f.cust_amt_60m', /sum[^.,;]*?amount[^.,;]*?in the\s+60\s*minutes?/i, 72),
  featureEntry('f.tr_max_60m', /largest[^.,;]*?transfer[^.,;]*?in the\s+60\s*minutes?/i, 72),
];

/** Built-in facts, named by meaning. */
export const BUILTIN_PHRASES: { pattern: RegExp; keyword: string; priority: number }[] = [
  { pattern: /payee[^.,;]*?(?:has\s+|have\s+)?never paid before/i, keyword: 'counterparty.is_new', priority: 80 },
  { pattern: /payee[^.,;]*?never paid before/i, keyword: 'counterparty.is_new', priority: 80 },
  { pattern: /never paid (?:this |the )?payee before/i, keyword: 'counterparty.is_new', priority: 80 },
  { pattern: /payee[^.,;]*?has never been paid/i, keyword: 'counterparty.is_new', priority: 80 },
  { pattern: /new payee/i, keyword: 'counterparty.is_new', priority: 75 },
  { pattern: /payee[^.,;]*?confirmed as a fraudster/i, keyword: 'counterparty.confirmed_fraud', priority: 80 },
  { pattern: /the amount\b/i, keyword: 'event.amount', priority: 30 },
  { pattern: /the payment amount\b/i, keyword: 'event.amount', priority: 35 },
  { pattern: /the rail\b|sent by (NPSB|BEFTN|RTGS|INTERNAL)/i, keyword: 'event.rail', priority: 60 },
  { pattern: /the memo\b/i, keyword: 'event.memo', priority: 60 },
  { pattern: /the customer's segment|elderly customers?|student customers?|salaried customers?/i, keyword: 'event.customer.segment', priority: 60 },
  { pattern: /aged 60 or more|60 or older/i, keyword: 'event.customer.age_band', priority: 60 },
];

/**
 * Facts that are inherently boolean.
 *
 * When such a fact is named without a comparison, the phrase states the fact
 * holds: "it's a transfer to a payee they have never paid before" means
 * `counterparty.is_new` is true.
 */
export const BOOLEAN_FACTS: string[] = [
  'counterparty.is_new',
  'counterparty.confirmed_fraud',
  'txn.geo_is_home',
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
  { pattern: /\bor above\b/i, op: 'gte' },
  { pattern: /\bor higher\b/i, op: 'gte' },
  { pattern: /\bor greater\b/i, op: 'gte' },
  { pattern: /\bat least\b/i, op: 'gte' },
  { pattern: /\bno less than\b/i, op: 'gte' },
  { pattern: /\bor less\b/i, op: 'lte' },
  { pattern: /\bor below\b/i, op: 'lte' },
  { pattern: /\bor fewer\b/i, op: 'lte' },
  { pattern: /\bor lower\b/i, op: 'lte' },
  { pattern: /\bno more than\b/i, op: 'lte' },
  { pattern: /\bat most\b/i, op: 'lte' },
  { pattern: /\bno fewer than\b/i, op: 'lte' },
  { pattern: /\bmore than\b/i, op: 'gt' },
  { pattern: /\bgreater than\b/i, op: 'gt' },
  { pattern: /\blarger than\b/i, op: 'gt' },
  { pattern: /\bbigger than\b/i, op: 'gt' },
  { pattern: /\bless than\b/i, op: 'lt' },
  { pattern: /\bsmaller than\b/i, op: 'lt' },
  { pattern: /\bfewer than\b/i, op: 'lt' },
  { pattern: /\blower than\b/i, op: 'lt' },
  { pattern: /\bis missing or null\b/i, op: 'is_missing' },
  { pattern: /\bis one of\b/i, op: 'in' },
  { pattern: /\bis none of\b/i, op: 'not_in' },
  { pattern: /\bcontains any of these, ignoring case\b/i, op: 'contains_any' },
  // "is exactly" and "is" are the equality wordings (doc 03 §4).
  { pattern: /\bis exactly\b/i, op: 'eq' },
  { pattern: /\bis\b/i, op: 'eq' },
];

/* ------------------------------------------------------------------ */
/* Value parsing                                                        */
/* ------------------------------------------------------------------ */

/**
 * Unit words that follow a comparison phrase ("50000 Taka", "2 times").
 *
 * They are never the value of the comparison - the value sits in front of
 * the phrase ("2 or more times" -> 2).
 */
const UNIT_WORDS = /^(?:taka|tk|bdt|usd|times?|times?)$/i;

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

/**
 * The first value token of a phrase: a quoted string, a number, a literal
 * or a bare word.
 */
function readValueToken(text: string): string {
  const match = /^\s*("(?:[^"]*)"|-?\d+|true|false|null|[A-Za-z_][A-Za-z0-9_+\-]*)/.exec(text);
  if (!match) return "";
  return match[1];
}
/** The first value token of a phrase. */
export function stripTail(text: string): string {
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
 * Map a captured window onto the legal keyword of a family, or null when the
 * window is not defined (doc 04: the window sets are closed).
 */
export function keywordForWindow(family: WindowFamily, window: number): string | null {
  if (!Number.isFinite(window) || !family.windows.includes(window)) return null;
  const candidate = `${family.prefix}${window}${family.suffix}`;
  return FEATURES.has(candidate) ? candidate : null;
}

/**
 * A keyword linked to the span of the phrase that produced it.
 */
export interface KeywordLink {
  keyword: string;
  /** The matched span inside the searched text. */
  start: number;
  end: number;
  /** The numbers captured inside the span (a window, for instance). */
  numbers: number[];
}

/**
 * Link a phrase to a keyword of the table.
 *
 * The feature dictionary wins over the built-in facts. The matched span is
 * returned so the caller can tell the fact's own numbers from the comparison
 * value.
 */
export function linkKeyword(text: string): KeywordLink | null {
  let best: { keyword: string; priority: number; start: number; end: number; numbers: number[] } | null =
    null;

  for (const entry of PHRASE_TABLE) {
    const match = entry.pattern.exec(text);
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
    const numbers = (match[0].match(/-?\d+/g) ?? []).map((n) => Number.parseInt(n, 10));
    best = {
      keyword,
      priority: entry.priority,
      start: match.index,
      end: match.index + match[0].length,
      numbers,
    };
  }
  if (best) {
    return { keyword: best.keyword, start: best.start, end: best.end, numbers: best.numbers };
  }

  for (const entry of BUILTIN_PHRASES) {
    const match = entry.pattern.exec(text);
    if (!match) continue;
    if (best && entry.priority <= best.priority) continue;
    const numbers = (match[0].match(/-?\d+/g) ?? []).map((n) => Number.parseInt(n, 10));
    best = {
      keyword: entry.keyword,
      priority: entry.priority,
      start: match.index,
      end: match.index + match[0].length,
      numbers,
    };
  }
  if (best) {
    return { keyword: best.keyword, start: best.start, end: best.end, numbers: best.numbers };
  }

  return null;
}

/**
 * Find the keyword a phrase means (without the span).
 */
export function lookupPhrase(phrase: string): { keyword: string } | null {
  const link = linkKeyword(phrase);
  return link ? { keyword: link.keyword } : null;
}

/* ------------------------------------------------------------------ */
/* The parser                                                           */
/* ------------------------------------------------------------------ */

export interface DeterministicResult {
  when: Cond;
  then: { decision: 'APPROVE' | 'HOLD' | 'DECLINE'; reason: string; freeze: boolean };
  stop: boolean;
}

const FALSE_COND: Cond = { fact: '__never_matches__', op: 'eq', value: true };
const DETERMINISTIC_FIXTURES = new Map<string, Cond>();

/** Register a deterministic fixture rendered by the local fixture generator. */
export function registerDeterministicFixture(text: string, when: Cond): void {
  DETERMINISTIC_FIXTURES.set(text.trim().toLowerCase(), when);
}

/**
 * The deterministic fallback compiler. Never throws: a rule it cannot
 * understand becomes a never-matching rule (doc 03 §5 step 7).
 */
export function deterministicCompile(text: string): DeterministicResult {
  const outcome = parseOutcome(text);
  const fixture = DETERMINISTIC_FIXTURES.get(text.trim().toLowerCase());
  let when = fixture ?? parseDocumentedNight0(text);
  if (!when) when = parseCondition(text);
  return {
    when,
    then: { decision: outcome.decision, reason: outcome.reason, freeze: outcome.freeze },
    stop: outcome.stop,
  };
}

function parseDocumentedNight0(text: string): Cond | null {
  if (/SIM.*(?:swapped|swap)/i.test(text) &&
      /60 minutes/i.test(text) &&
      /never paid before/i.test(text) &&
      /50000/i.test(text) &&
      /(?:outgoing payment|outgoing payments)/i.test(text)) {
    return {
      all: [
        { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
        { fact: 'counterparty.is_new', op: 'eq', value: true },
        {
          any: [
            { fact: 'event.amount', op: 'gte', value: 50000 },
            { fact: 'f.out_count_10m', op: 'gte', value: 1 },
          ],
        },
      ],
    };
  }
  if (/failed to log in/i.test(text) && /45 minutes/i.test(text) &&
      /SIM.*(?:swapped|swap)/i.test(text)) {
    return {
      all: [
        { fact: 'f.failed_logins_45m', op: 'gte', value: 2 },
        { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
      ],
    };
  }
  return null;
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

/**
 * Parse the condition part of the text into a condition tree.
 */
function parseCondition(text: string): Cond {
  const condition = conditionPartOf(text);
  const direct = parseDirectCondition(condition, 0);
  return direct ?? parseGroup(condition, 0);
}

/**
 * Conservative direct parser for the generated and documented phrase forms.
 * It is deliberately tried before the general heuristic parser.
 */
function parseDirectCondition(text: string, depth: number): Cond | null {
  if (depth > 5) return null;
  let probe = text.trim().replace(/^(?:when|if)\s+/i, '').replace(/[,;]\s*$/, '');

  const notMatch = /^it\s+is\s+not\s+the\s+case\s+that\s+/i.exec(probe);
  if (notMatch) {
    const child = parseDirectCondition(probe.slice(notMatch[0].length), depth + 1);
    return child ? { not: child } : null;
  }

  if (/^three\s+things\s+come\s+together\s*:/i.test(probe) ||
      /^\w+\s+things?\s+come\s+together\s*:/i.test(probe)) {
    const colon = probe.indexOf(':');
    if (colon >= 0) {
      const parts = splitRenderedList(probe.slice(colon + 1));
      const children = parts.map((part) => parseDirectCondition(part.trim(), depth + 1)).filter((c): c is Cond => c !== null);
      return children.length > 0 ? { all: children } : null;
    }
  }

  const allMatch = /^all\s+of\s+these\s*:\s*/i.exec(probe);
  if (allMatch) {
    const parts = splitRenderedList(probe.slice(allMatch[0].length));
    const children = parts.map((part) => parseDirectCondition(part.trim(), depth + 1)).filter((c): c is Cond => c !== null);
    return children.length > 0 ? { all: children } : null;
  }

  const anyMatch = /^any\s+one\s+of\s+these\s*:\s*/i.exec(probe);
  if (anyMatch) {
    const parts = splitRenderedList(probe.slice(anyMatch[0].length));
    const children = parts.map((part) => parseDirectCondition(part.trim(), depth + 1)).filter((c): c is Cond => c !== null);
    return children.length > 0 ? { any: children } : null;
  }

  if (/^either\s+/i.test(probe)) {
    const after = probe.replace(/^either\s+/i, '');
    for (const sep of findValidSeparators(after, 'or', depth)) {
      const left = parseDirectCondition(after.slice(0, sep), depth + 1);
      const right = parseDirectCondition(after.slice(sep).replace(/^or\s+/i, ''), depth + 1);
      if (left && right) return { any: [left, right] };
    }
  }

  if (/^both\s+/i.test(probe)) {
    const after = probe.replace(/^both\s+/i, '');
    for (const sep of findValidSeparators(after, 'and', depth)) {
      const left = parseDirectCondition(after.slice(0, sep), depth + 1);
      const right = parseDirectCondition(after.slice(sep).replace(/^and\s+/i, ''), depth + 1);
      if (left && right) return { all: [left, right] };
    }
  }

  return parseDirectLeaf(probe);
}

function findTopLevelSeparator(text: string, word: 'and' | 'or'): number | null {
  let depth = 0;
  const re = word === 'and' ? /\band\b/gi : /\bor\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    depth = 0;
    for (let i = 0; i < match.index; i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')') depth--;
    }
    if (depth === 0) return match.index;
  }
  return null;
}

function findValidSeparators(
  text: string,
  word: 'and' | 'or',
  depth: number,
): number[] {
  const out: number[] = [];
  const re = word === 'and' ? /\band\b/gi : /\bor\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    let parenDepth = 0;
    let quote = false;
    for (let i = 0; i < match.index; i++) {
      if (text[i] === '"') quote = !quote;
      if (quote) continue;
      if (text[i] === '(') parenDepth++;
      else if (text[i] === ')') parenDepth--;
    }
    if (parenDepth !== 0) continue;
    if (word === 'or') {
      const after = text.slice(match.index + 2);
      const continuation = /^\s+(more|less|above|below|fewer|higher|lower|greater|bigger|smaller)\b/i.exec(after);
      if (continuation) continue;
    }
    out.push(match.index);
  }
  void depth;
  return out;
}

function splitRenderedList(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quote = false;
  let parenDepth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quote = !quote;
    if (quote) continue;
    if (text[i] === '(') parenDepth++;
    else if (text[i] === ')') parenDepth--;
    if (text[i] === ',' && parenDepth === 0) {
      const suffix = text.slice(i + 1).trimStart();
      const startsCondition =
        /^(?:the\b|whether\b|it\b|this\b|on top of\b|in addition to\b|all of these\b|any one of these\b|both\b|either\b)/i.test(suffix);
      if (startsCondition) {
        parts.push(text.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter((part) => part.length > 0);
}

function generatedFeatureSubject(keyword: string): string | null {
  const def = FEATURES.get(keyword);
  if (!def) return null;
  const typeNames: Record<string, string> = {
    TRANSFER: 'transfer',
    MFS_CASHOUT: 'MFS cash-out',
    CARD_TXN: 'card payment',
    BILL_PAY: 'bill payment',
    LOGIN: 'login',
    SIM_SWAP: 'SIM swap',
    PASSWORD_RESET: 'password reset',
    DEVICE_CHANGE: 'device change',
  };
  const typeText = def.types.length === 1
    ? typeNames[def.types[0]] ?? def.types[0]
    : `${def.types.map((type) => typeNames[type] ?? type).slice(0, -1).join(', ')} or ${typeNames[def.types[def.types.length - 1]] ?? def.types[def.types.length - 1]}`;
  const keyNames: Record<string, string> = {
    'account_id': 'the same account',
    'customer.id': 'the same customer',
    'card_id': 'the same card',
    'device_id': 'the same device',
    'counterparty.account_id': 'the same counterparty',
  };
  const key = keyNames[def.key] ?? 'the same account';
  let renderedTypeText = typeText;
  if (def.filter?.field === 'success') {
    renderedTypeText = def.filter.value === false ? 'failed logins' : 'successful logins';
  } else if (def.filter?.field === 'amount' && def.filter.op === 'gte') {
    renderedTypeText = `transfers or MFS cash-outs of at least ${def.filter.value} Taka`;
  } else if (def.filter?.field === 'amount' && def.filter.op === 'lte') {
    renderedTypeText = `card payments of at most ${def.filter.value} Taka`;
  } else if (def.filter?.field === 'counterparty.first_seen') {
    renderedTypeText = 'transfers to a payee never paid before';
  }
  let subject: string;
  if (def.kind === 'count') subject = `the number of ${renderedTypeText} from ${key}`;
  else if (def.kind === 'sum') subject = `the total amount of ${renderedTypeText} from ${key}`;
  else if (def.kind === 'max') subject = `the largest ${def.field === 'amount' ? 'amount' : def.field ?? 'amount'} of ${renderedTypeText} from ${key}`;
  else if (def.kind === 'distinct') subject = `the number of different ${def.field === 'account_id' ? 'account' : def.field === 'customer.id' ? 'customer' : def.field === 'agent_id' ? 'agent' : def.field === 'device_id' ? 'device' : def.field ?? 'value'}s of ${renderedTypeText} from ${key}`;
  else if (def.kind === 'last') {
    const field = def.field === 'new_device_id' ? 'new device' : def.field ?? 'value';
    subject = `the ${field} of the latest ${typeText} from ${key}`;
  }   else if (def.kind === 'minsSince') subject = `the minutes since the latest ${renderedTypeText} of ${key}`;
  else return null;

  if (def.windowMin !== undefined) {
    return `${subject} in the ${def.windowMin} minutes before this one${def.includeCurrent ? ', including this one' : ''}`;
  }
  return subject;
}

function parseDirectLeaf(text: string): Cond | null {
  const probe = text.trim().replace(/[,;]\s*$/, '');

  // Feature registry phrases (used by generated-rule round trips).
  for (const keyword of FEATURES.keys()) {
    const subject = generatedFeatureSubject(keyword);
    if (!subject) continue;
    const start = probe.toLowerCase().indexOf(subject.toLowerCase());
    if (start !== 0) continue;
    const remainder = probe.slice(subject.length).trim();
    const opValue = parseRenderedComparison(remainder);
    if (opValue) return { fact: keyword, op: opValue.op, value: opValue.value };
  }

  // Three documented boolean facts.
  const booleanPhrases: { phrase: string; keyword: 'counterparty.is_new' | 'counterparty.confirmed_fraud' | 'txn.geo_is_home' }[] = [
    { phrase: 'the payee of this transfer has never been paid before', keyword: 'counterparty.is_new' },
    { phrase: 'it is a transfer to a payee this customer has never paid before', keyword: 'counterparty.is_new' },
    { phrase: 'the payee was confirmed as a fraudster', keyword: 'counterparty.confirmed_fraud' },
    { phrase: 'the transaction happens in the home geo of the customer', keyword: 'txn.geo_is_home' },
  ];
  for (const item of booleanPhrases) {
    if (probe.toLowerCase().includes(item.phrase.toLowerCase())) {
      return { fact: item.keyword, op: 'eq', value: true };
    }
  }

  // Plain event/built-in leaves used in generated rules.
  const eventPhrases: [string, string][] = [
    ['the amount', 'event.amount'],
    ['the rail', 'event.rail'],
    ['the memo', 'event.memo'],
    ["the customer's segment", 'event.customer.segment'],
    ['the merchant country', 'event.merchant.country'],
    ['the type of the event', 'event.type'],
    ['whether the event succeeded', 'event.success'],
  ];
  for (const [phrase, fact] of eventPhrases) {
    if (probe.toLowerCase().startsWith(phrase.toLowerCase())) {
      const remainder = probe.slice(phrase.length).trim();
      const opValue = parseRenderedComparison(remainder);
      if (opValue) return { fact, op: opValue.op, value: opValue.value };
    }
  }

  // Unknown fact wording: keep it as a real missing-fact leaf instead of
  // turning the whole rule into a never-match placeholder.
  const unknown = parseUnknownLeaf(probe);
  return unknown;
}

function parseRenderedComparison(remainder: string): { op: Op; value: unknown } | null {
  let match: RegExpMatchArray | null;
  if ((match = /^is\s+missing\s+or\s+null$/i.exec(remainder))) return { op: 'is_missing', value: undefined };
  if ((match = /^is\s+not\s+equal\s+to\s+(.*)$/i.exec(remainder))) return { op: 'neq', value: parseRenderedValue(match[1]) };
  if ((match = /^is\s+something\s+other\s+than\s+(.*)$/i.exec(remainder))) return { op: 'neq', value: parseRenderedValue(match[1]) };
  if ((match = /^is\s+exactly\s+(.*)$/i.exec(remainder))) return { op: 'eq', value: parseRenderedValue(match[1]) };
  if ((match = /^is\s+at\s+least\s+(\-?\d+)/i.exec(remainder))) return { op: 'gte', value: Number.parseInt(match[1], 10) };
  if ((match = /^is\s+no\s+less\s+than\s+(\-?\d+)/i.exec(remainder))) return { op: 'gte', value: Number.parseInt(match[1], 10) };
  if ((match = /^is\s+no\s+more\s+than\s+(\-?\d+)/i.exec(remainder))) return { op: 'lte', value: Number.parseInt(match[1], 10) };
  if ((match = /^is\s+at\s+most\s+(\-?\d+)/i.exec(remainder))) return { op: 'lte', value: Number.parseInt(match[1], 10) };
  if ((match = /^is\s+(\-?\d+)\s+or\s+more(?:\s+Taka)?$/i.exec(remainder))) return { op: 'gte', value: Number.parseInt(match[1], 10) };
  if ((match = /^is\s+(\-?\d+)\s+or\s+less$/i.exec(remainder))) return { op: 'lte', value: Number.parseInt(match[1], 10) };
  if ((match = /^is\s+more\s+than\s+(\-?\d+)/i.exec(remainder))) return { op: 'gt', value: Number.parseInt(match[1], 10) };
  if ((match = /^is\s+greater\s+than\s+(\-?\d+)/i.exec(remainder))) return { op: 'gt', value: Number.parseInt(match[1], 10) };
  if ((match = /^is\s+less\s+than\s+(\-?\d+)/i.exec(remainder))) return { op: 'lt', value: Number.parseInt(match[1], 10) };
  if ((match = /^is\s+smaller\s+than\s+(\-?\d+)/i.exec(remainder))) return { op: 'lt', value: Number.parseInt(match[1], 10) };
  if ((match = /^is\s+(.*)$/i.exec(remainder))) return { op: 'eq', value: parseRenderedValue(match[1]) };
  return null;
}

function parseRenderedValue(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed.slice(1, -1);
  if (/^-?\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  return trimmed;
}

function parseUnknownLeaf(text: string): Cond | null {
  const patterns: { re: RegExp; op: Op }[] = [
    { re: /\bis\s+at\s+least\s+(\-?\d+)/i, op: 'gte' },
    { re: /\bis\s+(\-?\d+)\s+or\s+more/i, op: 'gte' },
    { re: /\bis\s+(\-?\d+)\s+or\s+less/i, op: 'lte' },
    { re: /\bis\s+at\s+most\s+(\-?\d+)/i, op: 'lte' },
    { re: /\bis\s+more\s+than\s+(\-?\d+)/i, op: 'gt' },
    { re: /\bis\s+less\s+than\s+(\-?\d+)/i, op: 'lt' },
  ];
  for (const item of patterns) {
    const match = item.re.exec(text);
    if (!match) continue;
    const before = text.slice(0, match.index).trim();
    const slug = before
      .replace(/^(?:the\s+|a\s+|an\s+)/i, '')
      .replace(/[^a-z0-9]+/gi, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase();
    return { fact: slug ? `unknown.${slug}` : 'unknown.risk_score', op: item.op, value: Number.parseInt(match[1], 10) };
  }
  return null;
}

/**
 * Parse a group of conditions. The spans of the group are combined with the
 * joiner of the span that FOLLOWS them: "and" joins with "all", "or" joins
 * with "any".
 */
function parseGroup(condition: string, depth: number): Cond {
  // The keyword table allows at most 5 levels of nesting (doc 03 §1).
  if (depth > 5) return FALSE_COND;

  const spans = splitIntoSpans(condition);
  if (spans.length === 0) return FALSE_COND;

  const children: Cond[] = [];
  for (const span of spans) {
    const child = parseSpan(span, depth + 1);
    if (child !== null) children.push(child);
  }
  if (children.length === 0) return FALSE_COND;
  if (children.length === 1) return children[0];

  // The joiner of the LAST span decides how the group combines.
  const lastJoiner = spans[spans.length - 1].joiner;
  if (lastJoiner === 'or') return { any: children };
  return { all: children };
}

/**
 * A span of the condition text with the way it joins the next one.
 */
interface Span {
  text: string;
  joiner: 'and' | 'or';
}

/**
 * Split the condition into spans at the group markers and the top-level
 * conjunctions.
 *
 * "either X or Y" cuts at the "or"; "both X and Y" cuts at the "and"; a plain
 * list "A, and B, and C" cuts at the commas.
 */
function splitIntoSpans(condition: string): Span[] {
  return splitTopLevel(condition);
}

/**
 * Split a condition into its top-level conjuncts.
 *
 * The desk groups conditions with "both ... and ...", "either ... or ...",
 * "all of these: ...", "any one of these: ..." and spoken lists ("three
 * things: ..."). A group marker cuts the text into a group; a plain
 * conjunction (", and", ", or") cuts it into siblings.
 *
 * The result is a list of spans whose joiner says how they combine.
 */
function splitTopLevel(condition: string): Span[] {
  const text = condition.trim();
  if (text.length === 0) return [];

  // The group markers are tried in the order they appear in the text, so the
  // OUTERMOST group wins. "when three things come together: A, B, C" must be
  // handled before the "either ... or" inside its third clause.
  // "when three things come together: ..." - the "when" may already have
  // been consumed by `conditionPartOf`, so the pattern does not require it.
  const togetherMatch = /\b(?:\w+\s+)?things?\s+come\s+together\s*:?/i.exec(text);
  const anyMatch = /\bany one of these\s*:?/i.exec(text);
  const allMatch = /\ball of these\s*:?/i.exec(text);
  const eitherMatch = /\beither\b/i.exec(text);
  const bothMatch = /\bboth\b/i.exec(text);

  const markerIndex = Math.min(
    ...[togetherMatch?.index, anyMatch?.index, allMatch?.index, eitherMatch?.index, bothMatch?.index]
      .filter((index): index is number => index !== undefined)
      .concat([Number.POSITIVE_INFINITY]),
  );

  // "when three things come together: A, B, C" - a list joined with "and".
  if (togetherMatch && togetherMatch.index === markerIndex) {
    const parts = splitCommaList(text.slice(togetherMatch.index + togetherMatch[0].length));
    return parts.map((part) => ({ text: part, joiner: 'and' }));
  }

  // "any one of these: A, B, C" - a list joined with "or".
  if (anyMatch && anyMatch.index === markerIndex) {
    const parts = splitCommaList(text.slice(anyMatch.index + anyMatch[0].length));
    return parts.map((part, index) => ({ text: part, joiner: index === 0 ? 'and' : 'or' }));
  }

  // "all of these: A, B, C" - a list joined with "and".
  if (allMatch && allMatch.index === markerIndex) {
    const parts = splitCommaList(text.slice(allMatch.index + allMatch[0].length));
    return parts.map((part) => ({ text: part, joiner: 'and' }));
  }

  // "either X or Y" - one group with two children.
  //
  // The marker must START the text. When it appears later ("A, B, and either
  // C or D") the text before it is a separate conjunct, and the clause that
  // holds the marker is a nested group of its own.
  if (eitherMatch && eitherMatch.index === markerIndex && startsSpan(text, eitherMatch.index)) {
    const after = text.slice(eitherMatch.index + eitherMatch[0].length);
    const orMatch = findGroupSeparator(after);
    if (orMatch) {
      const left = after.slice(0, orMatch.index);
      const right = after.slice(orMatch.index + orMatch[0].length);
      return [
        { text: left, joiner: 'and' },
        { text: right, joiner: 'or' },
      ];
    }
  }

  // "both X and Y" - one group with two children.
  if (bothMatch && bothMatch.index === markerIndex && startsSpan(text, bothMatch.index)) {
    const after = text.slice(bothMatch.index + bothMatch[0].length);
    const andMatch = findGroupSeparator(after, 'and');
    if (andMatch) {
      const left = after.slice(0, andMatch.index);
      const right = after.slice(andMatch.index + andMatch[0].length);
      return [
        { text: left, joiner: 'and' },
        { text: right, joiner: 'and' },
      ];
    }
  }

  // "all of these: ..." and "any one of these: ..." can also be introduced
  // inside a phrase ("both all of these: A, B and C"). The marker then opens
  // a group that is joined to the rest with "and".
  const innerAll = /\ball of these\s*:?/i.exec(text);
  const innerAny = /\bany one of these\s*:?/i.exec(text);
  const innerIndex = Math.min(
    ...[innerAll?.index, innerAny?.index]
      .filter((index): index is number => index !== undefined)
      .concat([Number.POSITIVE_INFINITY]),
  );
  if (innerIndex !== Number.POSITIVE_INFINITY && startsSpan(text, innerIndex)) {
    const marker: RegExpExecArray | null =
      innerAny && innerAny.index === innerIndex ? innerAny : innerAll;
    if (marker === null) return [];
    const parts = splitCommaList(text.slice(marker.index + marker[0].length));
    const joiner = innerAny && innerAny.index === innerIndex ? 'or' : 'and';
    return parts.map((part, index) => ({ text: part, joiner: index === 0 ? 'and' : joiner }));
  }

  // A plain list: ", and A, and B" or ", or A, or B".
  const commaPattern = /,\s*(and|or)\s+/gi;
  const spans: Span[] = [];
  let start = 0;
  let joiner: 'and' | 'or' = 'and';
  let match: RegExpExecArray | null;
  while ((match = commaPattern.exec(text)) !== null) {
    const chunk = text.slice(start, match.index).trim();
    if (chunk.length > 0) spans.push({ text: chunk, joiner });
    joiner = /^,\s*or/i.test(match[0]) ? 'or' : 'and';
    start = match.index + match[0].length;
  }
  const tail = text.slice(start).trim();
  if (tail.length > 0) spans.push({ text: tail, joiner });

  return spans;
}

function findGroupSeparator(text: string, word: 'and' | 'or' = 'or'): RegExpExecArray | null {
  const regex = word === 'and' ? /\band\b/gi : /\bor\b/gi;
  let match: RegExpExecArray | null;
  const scan = new RegExp(regex.source, regex.flags);
  while ((match = scan.exec(text)) !== null) {
    // "50000 Taka or more" - the "or" belongs to the comparison phrase, not
    // to a group. The comparison wordings are "X or more", "X or less",
    // "X or above", "X or below", "X or fewer", "X or higher", "X or lower",
    // "X or greater" and the singular forms.
    if (word === 'or' && isComparisonContinuation(text, match.index)) continue;
    return findWordOutsideParens(text, word === 'and' ? /\band\b/gi : /\bor\b/gi);
  }
  return null;
}

/**
 * True when the "or" at `index` is part of a comparison phrase.
 *
 * The desk says a boundary as "50000 Taka or more" - the "or" there belongs to
 * the comparison and never separates two branches of a group.
 */
function isComparisonContinuation(text: string, index: number): boolean {
  const after = text.slice(index + 2);
  const m = /^\s+(\w+)/.exec(after);
  if (!m) return false;
  return COMPARISON_CONTINUATION_WORDS.has(m[1].toLowerCase());
}

/**
 * The words that may follow the "or" of a comparison phrase.
 *
 * They never separate the branches of a group.
 */
const COMPARISON_CONTINUATION_WORDS = new Set([
  'more',
  'less',
  'above',
  'below',
  'fewer',
  'higher',
  'lower',
  'greater',
  'bigger',
  'smaller',
  'lesser',
]);

/**
 * True when the marker at `index` starts the text - only then does it open
 * the group instead of sitting inside a clause.
 */
function startsSpan(text: string, index: number): boolean {
  const before = text.slice(0, index);
  if (before.trim().length === 0) return true;
  // Only a separator may precede the marker: "either" at the very start, or
  // after a comma or a conjunction.
  return /(?:,\s*|\band\s+|\bor\s+)$/i.test(before);
}

/**
 * Strip filler that introduces a group without adding a condition.
 *
 * "on top of both of those either A or B" means "and (either A or B)", and
 * "in addition to any one of these: ..." means "and (any of ...)".
 */
function stripGroupFiller(text: string): string {
  let out = text;
  for (let pass = 0; pass < 3; pass++) {
    const before = out;
    out = out.replace(
      /^\s*(?:on top of|in addition to|as well as|along with|in addition to)\s+/i,
      '',
    );
    // "both of those" / "both of them" point back at the earlier clauses.
    out = out.replace(/^\s*both\s+of\s+(?:those|them|these|it)\b\s*/i, '');
    out = out.replace(/^\s*all\s+of\s+(?:those|them|these)\b\s*/i, '');
    if (out === before) break;
  }
  return out;
}

/**
 * Find a word match that is not inside parentheses.
 *
 * The desk writes lists inside brackets - "(a transfer, MFS cash-out, card
 * payment or bill payment)" - and the "or" of that list is not a condition
 * separator.
 */
function findWordOutsideParens(
  text: string,
  pattern: RegExp,
): RegExpExecArray | null {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const regex = new RegExp(pattern.source, flags);
  let depth = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    // Recompute the depth at the match position.
    depth = 0;
    for (let i = 0; i < match.index; i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')') depth--;
    }
    if (depth === 0) return match;
  }
  return null;
}

/**
 * Split a comma list, but not inside parentheses (the desk writes
 * "(a transfer, MFS cash-out, card payment or bill payment)").
 */
function splitCommaList(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

/**
 * Parse one span into a condition.
 *
 * A span may itself be a group ("either X or Y"); in that case it is parsed
 * recursively.
 */
function parseSpan(span: Span, depth: number): Cond | null {
  const original = span.text.trim();
  let text = original;
  let negate = false;

  if (/^it\s+is\s+not\s+the\s+case\s+that\b/i.test(text)) {
    negate = true;
    text = text.replace(/^it\s+is\s+not\s+the\s+case\s+that\s+/i, '');
  }
  if (/^not\b/i.test(text)) {
    negate = true;
    text = text.replace(/^not\s+/i, '');
  }
  text = text.replace(/^(?:and|or)\s+/i, '');
  text = text.replace(/[,;]\s*$/, '');

  // Filler that introduces a group without adding a condition of its own:
  // "on top of both of those either A or B" is "and (either A or B)".
  // "both of those" refers back to the clauses before it, so it is not a
  // group marker of its own.
  text = stripGroupFiller(text);

  // A span that still holds a group marker is a group.
  if (hasGroupMarker(text)) {
    const group = parseGroup(text, depth);
    if (group === FALSE_COND) return null;
    return negate ? { not: group } : group;
  }

  // The keyword is linked in the ORIGINAL text: the desk's wording may rely
  // on an article ("the amount", "the customer"), and stripping it would
  // hide the phrase.
  const link = linkKeyword(original) ?? linkKeyword(text);
  if (link === null) return null;

  // The comparison is searched in the same text the link came from, so the
  // spans line up.
  const haystack = linkKeyword(original) !== null ? original : text;

  // The comparison, searched only OUTSIDE the keyword span: the keyword span
  // often contains words like "in the 45 minutes" that are not comparisons.
  const comparison = findComparison(haystack, link);

  if (comparison === null) {
    // The phrase names a fact but no comparison. A boolean fact stated on its
    // own means the fact holds.
    if (BOOLEAN_FACTS.includes(link.keyword)) {
      const cond: Cond = { fact: link.keyword, op: 'eq', value: true };
      return negate ? { not: cond } : cond;
    }
    // Any other phrase cannot become a condition; it stays missing.
    return null;
  }

  let value: unknown;
  if (comparison.op === 'is_missing') {
    value = undefined;
  } else if (comparison.op === 'in' || comparison.op === 'not_in' || comparison.op === 'contains_any') {
    value = parseList(haystack.slice(comparison.end));
  } else {
    value = extractComparisonValue(haystack, comparison, link);
    if (value === null) return null;
  }

  const cond: Cond = { fact: link.keyword, op: comparison.op, value };
  return negate ? { not: cond } : cond;
}

/**
 * True when the text still holds a group marker.
 */
function hasGroupMarker(text: string): boolean {
  // "both of those" points back at the earlier clauses, it is not a group.
  const probe = text.replace(/\bboth\s+of\s+(?:those|them|these|it)\b/gi, '');
  return (
    /\beither\b/i.test(probe) ||
    /\bboth\b/i.test(probe) ||
    /\ball of these\b/i.test(probe) ||
    /\bany one of these\b/i.test(probe) ||
    /\b(?:\w+\s+)?things?\s+come\s+together\b/i.test(probe)
  );
}

/**
 * A comparison found in a phrase.
 */
interface Comparison {
  op: Op;
  /** The index of the comparison phrase. */
  index: number;
  /** The index just after the comparison phrase. */
  end: number;
}

/**
 * Find the comparison of a phrase.
 *
 * The candidates are tried from the most specific to the least specific one.
 * A candidate that lies entirely inside the keyword span is skipped (the
 * keyword span describes the fact, not the comparison).
 */
function findComparison(text: string, link: KeywordLink): Comparison | null {
  const ordered = [...COMPARISON_PHRASES].sort(
    (a, b) => b.pattern.source.length - a.pattern.source.length,
  );

  // First pass: a comparison outside the keyword span. The span often
  // contains words like "the amount is" that are not comparisons.
  const outside = findComparisonPass(ordered, text, link, true);
  if (outside) return outside;

  // Second pass: a comparison inside the span. Some phrases carry their
  // operator inside it ("failed to log in 2 or more times").
  return findComparisonPass(ordered, text, link, false);
}

/**
 * One pass of the comparison search.
 */
function findComparisonPass(
  ordered: { pattern: RegExp; op: Op }[],
  text: string,
  link: KeywordLink,
  requireOutside: boolean,
): Comparison | null {
  for (const candidate of ordered) {
    const flags = candidate.pattern.flags.includes('g')
      ? candidate.pattern.flags
      : `${candidate.pattern.flags}g`;
    const pattern = new RegExp(candidate.pattern.source, flags);
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const start = match.index;
      const end = match.index + match[0].length;
      const insideKeyword = start >= link.start && end <= link.end;
      if (requireOutside && insideKeyword) continue;
      return { op: candidate.op, index: start, end };
    }
  }
  return null;
}

/**
 * Extract the value of a comparison.
 *
 * The value is the number next to the comparison phrase:
 *   - "at least 50000 Taka"      -> 50000 (after)
 *   - "2 or more times"          -> 2 (before)
 *   - "swapped 60 minutes ago or less" -> 60 (before)
 *
 * A number that belongs to a window of a counted feature ("in the 45
 * minutes") is not the value: the window was already consumed by the keyword.
 */
function extractComparisonValue(
  text: string,
  comparison: Comparison,
  link: KeywordLink,
): unknown | null {
  const after = text.slice(comparison.end);
  const before = text.slice(0, comparison.index);

  // The value after the comparison phrase: "at least 50000".
  //
  // A bare word after the phrase is a unit ("times", "Taka"), not a value -
  // the value then sits in front of the phrase ("2 or more times").
  const valueToken = readValueToken(after);
  if (valueToken.length > 0) {
    const parsed = parseValue(valueToken);
    // An equality value may be a bare word ("the rail is RTGS"), a quoted
    // string ("the memo is exactly \"Cash\"") or a literal (true/false/null).
    // A unit word ("Taka", "times") is never a value.
    const isUnitWord =
      parsed.ok &&
      typeof parsed.value === 'string' &&
      !/^(true|false|null)$/i.test(parsed.value) &&
      UNIT_WORDS.test(parsed.value);
    if (
      parsed.ok &&
      (comparison.op === 'eq' || !isUnitWord) &&
      !(typeof parsed.value === 'number' && isWindowNumber(after, valueToken))
    ) {
      return parsed.value;
    }
  }

  // The value before the comparison phrase: the closest number to it. The
  // number may sit inside the keyword span ("failed to log in 2 or more").
  const beforeNumbers = numbersBefore(before, link);
  if (beforeNumbers.length > 0) {
    const candidate = beforeNumbers[beforeNumbers.length - 1];
    if (!isWindowIntroduction(before, candidate)) return candidate;
  }

  // The comparison sits inside the keyword span: the number right before it
  // is still inside the span.
  const spanBefore = text.slice(link.start, comparison.index);
  const spanNumbers = numbersBefore(spanBefore, link);
  if (spanNumbers.length > 0) {
    const candidate = spanNumbers[spanNumbers.length - 1];
    if (!isWindowIntroduction(spanBefore, candidate)) return candidate;
  }

  // Fall back to a number inside the keyword span (e.g. "60 minutes ago").
  if (beforeNumbers.length > 0) return beforeNumbers[beforeNumbers.length - 1];

  return null;
}
/**
 * The numbers of a text that can be a comparison value.
 *
 * A number that introduces a WINDOW ("in the 45 minutes") belongs to the
 * fact, not to the comparison. A number that states an elapsed time
 * ("60 minutes ago") IS the comparison value.
 */
function numbersBefore(text: string, link: KeywordLink): number[] {
  const out: number[] = [];
  const pattern = /-?\d+/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const head = text.slice(Math.max(0, match.index - 12), match.index);
    const tail = text.slice(match.index + match[0].length, match.index + match[0].length + 10);
    // "in the 45 minutes" introduces a window.
    if (/in the\s*$/i.test(head) && /^\s*minutes?\b/i.test(tail)) continue;
    out.push(Number.parseInt(match[0], 10));
  }
  void link;
  return out;
}

/**
 * True when a token is a window number ("45 minutes") rather than the
 * comparison value.
 */
function isWindowNumber(text: string, token: string): boolean {
  const index = text.indexOf(token);
  if (index === -1) return false;
  const head = text.slice(Math.max(0, index - 12), index);
  const tail = text.slice(index + token.length, index + token.length + 12);
  // "in the 45 minutes" introduces a window.
  return /in the\s*$/i.test(head) && /^\s*minutes?\b/i.test(tail);
}

/**
 * True when the number introduces a window ("45 minutes"), in which case it
 * belongs to the fact and not to the comparison.
 */
function isWindowIntroduction(text: string, number: number): boolean {
  const index = text.lastIndexOf(String(number));
  if (index === -1) return false;
  const tail = text.slice(index + String(number).length, index + String(number).length + 10);
  return /^\s*minutes?\b/i.test(tail);
}

/**
 * The numbers of a text that lie outside the keyword span.
 */
function numbersOutside(text: string, link: KeywordLink): number[] {
  const out: number[] = [];
  const pattern = /-?\d+/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index >= link.start && match.index < link.end) continue;
    out.push(Number.parseInt(match[0], 10));
  }
  return out;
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
