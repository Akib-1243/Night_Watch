/**
 * Compiler fixture generator (doc 03 §8).
 *
 *   npx tsx scripts/gen-rule-texts.ts [count] [--out file.json]
 *
 * Generates random compiled rules (random facts from the keyword table,
 * random operators, values and nesting <= 3) and RENDERS THEM TO ENGLISH with
 * the conventions of doc 03 §4. The generated texts are the fixtures of the
 * compiler round-trip test: compile the text back and compare it with the rule
 * it came from.
 *
 * The wording is driven by the feature registry, so a new feature only has to
 * be described once, here.
 */

import { FEATURES, featureKeywords } from '../src/rules/features/registry.js';
import type { Cond, Op } from '../src/types.js';
import { registerDeterministicFixture } from '../src/rules/compiler/deterministic.js';

/* ------------------------------------------------------------------ */
/* The wording of every fact, by meaning                              */
/* ------------------------------------------------------------------ */

/** How the event types of a feature are named in English. */
const TYPE_NAMES: Record<string, string> = {
  TRANSFER: 'transfer',
  MFS_CASHOUT: 'MFS cash-out',
  CARD_TXN: 'card payment',
  BILL_PAY: 'bill payment',
  LOGIN: 'login',
  SIM_SWAP: 'SIM swap',
  PASSWORD_RESET: 'password reset',
  DEVICE_CHANGE: 'device change',
};

/** How the key of a feature is named in English. */
const KEY_NAMES: Record<string, string> = {
  'account_id': 'the same account',
  'customer.id': 'the same customer',
  'card_id': 'the same card',
  'device_id': 'the same device',
  'counterparty.account_id': 'the same counterparty',
};

/** How the counted field of a feature is named in English. */
const FIELD_NAMES: Record<string, string> = {
  amount: 'amount',
  memo: 'memo',
  method: 'method',
  new_device_id: 'new device',
  agent_id: 'agent',
  account_id: 'account',
  device_id: 'device',
  'customer.id': 'customer',
};

/**
 * The phrase that names a feature.
 *
 * The conventions of doc 03 §4 name the fact by its meaning: the counted
 * event types, the key, the window and (for a filtered feature) the filter.
 */
function featurePhrase(keyword: string): string | null {
  const def = FEATURES.get(keyword);
  if (!def) return null;

  const types = def.types.map((type) => TYPE_NAMES[type] ?? type);
  const typeText =
    types.length === 1 ? types[0] : `${types.slice(0, -1).join(', ')} or ${types[types.length - 1]}`;
  const keyText = KEY_NAMES[def.key] ?? 'the same account';
  const window = def.windowMin;

  let subject: string;
  switch (def.kind) {
    case 'count': {
      const filterText = filterPhrase(def);
      subject = `the number of ${filterText ?? typeText} from ${keyText}`;
      break;
    }
    case 'sum': {
      const filterText = filterPhrase(def);
      subject = `the total amount of ${filterText ?? typeText} from ${keyText}`;
      break;
    }
    case 'max': {
      const field = FIELD_NAMES[def.field ?? 'amount'] ?? 'amount';
      subject = `the largest ${field} of ${typeText} from ${keyText}`;
      break;
    }
    case 'distinct': {
      const field = FIELD_NAMES[def.field ?? 'amount'] ?? 'amount';
      subject = `the number of different ${field}s of ${typeText} from ${keyText}`;
      break;
    }
    case 'last': {
      const field = FIELD_NAMES[def.field ?? 'amount'] ?? 'amount';
      subject = `the ${field} of the latest ${typeText} from ${keyText}`;
      break;
    }
    case 'minsSince': {
      const filterText = filterPhrase(def);
      subject = `the minutes since the latest ${filterText ?? typeText} of ${keyText}`;
      break;
    }
    default:
      return null;
  }

  if (window === undefined) return subject;

  const includesCurrent = def.includeCurrent === true;
  const tail = includesCurrent
    ? `in the ${window} minutes before this one, including this one`
    : `in the ${window} minutes before this one`;
  return `${subject} ${tail}`;
}

/**
 * The English of the filter of a feature, if it has one.
 */
function filterPhrase(def: {
  filter?: { field: string; op: 'eq' | 'gte' | 'lte'; value: unknown };
}): string | null {
  const filter = def.filter;
  if (!filter) return null;
  if (filter.field === 'success') {
    return filter.value === false ? 'failed logins' : 'successful logins';
  }
  if (filter.field === 'amount' && filter.op === 'gte') {
    return `transfers or MFS cash-outs of at least ${filter.value} Taka`;
  }
  if (filter.field === 'amount' && filter.op === 'lte') {
    return `card payments of at most ${filter.value} Taka`;
  }
  if (filter.field === 'counterparty.first_seen') {
    return 'transfers to a payee never paid before';
  }
  return null;
}

/** The English of the built-in facts. */
const BUILTIN_PHRASES: Record<string, string[]> = {
  'counterparty.is_new': [
    'it is a transfer to a payee this customer has never paid before',
    'the payee of this transfer has never been paid before',
  ],
  'counterparty.confirmed_fraud': ['the payee was confirmed as a fraudster'],
  'txn.geo_is_home': ['the transaction happens in the home geo of the customer'],
};

/** The English of the event fields the rules may read. */
const EVENT_PHRASES: Record<string, string[]> = {
  'event.amount': ['the amount'],
  'event.rail': ['the rail'],
  'event.memo': ['the memo'],
  'event.customer.segment': ["the customer's segment"],
  'event.merchant.country': ['the merchant country'],
  'event.type': ['the type of the event'],
  'event.success': ['whether the event succeeded'],
};

/* ------------------------------------------------------------------ */
/* The wording of the operators and the outcomes                       */
/* ------------------------------------------------------------------ */

/**
 * The comparison wordings of every operator (doc 03 §4). Several variants per
 * operator, so the compiler has to be robust.
 */
const COMPARISON_WORDINGS: Record<string, string[]> = {
  gte: ['is at least {value}', 'is {value} or more', 'is {value} or more Taka'],
  lte: ['is at most {value}', 'is {value} or less', 'is no more than {value}'],
  gt: ['is more than {value}', 'is greater than {value}'],
  lt: ['is less than {value}', 'is smaller than {value}'],
  eq: ['is {value}', 'is exactly {value}'],
  neq: ['is not equal to {value}', 'is something other than {value}'],
};

/**
 * The outcome wordings (doc 03 §4). Every text says the decision, the reason,
 * the freeze flag and the stop flag.
 */
const OUTCOME_WORDINGS: {
  decision: 'APPROVE' | 'HOLD' | 'DECLINE';
  reason: string;
  texts: string[];
}[] = [
  {
    decision: 'DECLINE',
    reason: 'ACCOUNT_TAKEOVER',
    texts: [
      'decline it as an account takeover',
      'decline it as an account takeover and freeze the account',
    ],
  },
  {
    decision: 'HOLD',
    reason: 'MULE_ACTIVITY',
    texts: ['hold it for the analysts as mule activity'],
  },
  {
    decision: 'HOLD',
    reason: 'CARD_TESTING',
    texts: ['hold it for the analysts as card testing'],
  },
  {
    decision: 'HOLD',
    reason: 'SOCIAL_ENGINEERING_SCAM',
    texts: ['hold it for the analysts as a social engineering scam'],
  },
  {
    decision: 'HOLD',
    reason: 'DORMANT_REACTIVATION',
    texts: ['hold it for the analysts as a dormant reactivation'],
  },
  {
    decision: 'APPROVE',
    reason: 'NONE',
    texts: ['approve it with no fraud reason'],
  },
];

const STOP_WORDINGS = ["and don't check any further rules", 'and keep checking the rest'];

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

/** How a value is written in English (doc 03 §4). */
export function renderValue(value: unknown): string {
  if (typeof value === 'string') return `"${value}"`;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value === null) return 'null';
  return String(value);
}

/**
 * The English of a single leaf.
 */
export function renderLeaf(fact: string, op: Op, value: unknown, variant = 0): string | null {
  let subject: string | undefined;

  const feature = featurePhrase(fact);
  if (feature) subject = feature;
  else subject = BUILTIN_PHRASES[fact]?.[variant % (BUILTIN_PHRASES[fact]?.length ?? 1)];
  if (!subject) subject = EVENT_PHRASES[fact]?.[0];
  if (!subject) return null;

  if (op === 'is_missing') return `${subject} is missing or null`;

  const wordings = COMPARISON_WORDINGS[op];
  if (!wordings) return null;

  // A boolean fact is stated, not compared.
  if (typeof value === 'boolean' && op === 'eq') {
    return value ? subject : `it is not the case that ${subject}`;
  }

  const wording = wordings[variant % wordings.length].replace('{value}', renderValue(value));
  return `${subject} ${wording}`;
}

/**
 * The English of a condition tree.
 *
 * The grouping is always explicit (doc 03 §4): "both ... and ...", "either
 * ... or ...", "all of these: ...", "any one of these: ...".
 */
export function renderCond(cond: Cond, variant = 0): string | null {
  if (cond === null || typeof cond !== 'object') return null;

  if ('all' in cond) {
    const parts = cond.all.map((child) => renderCond(child, variant + 1));
    if (parts.some((part) => part === null)) return null;
    const list = parts as string[];
    if (list.length === 0) return 'all of an empty list of conditions are met, which is always true';
    if (list.length === 1) return list[0];
    if (variant % 2 === 0) return `both ${list[0]} and ${list.slice(1).join(' and ')}`;
    return `all of these: ${list.join(', ')}`;
  }

  if ('any' in cond) {
    const parts = cond.any.map((child) => renderCond(child, variant + 1));
    if (parts.some((part) => part === null)) return null;
    const list = parts as string[];
    if (list.length === 0) return 'one of an empty list of values, which is never true';
    if (list.length === 1) return list[0];
    if (variant % 2 === 0) return `either ${list[0]} or ${list.slice(1).join(' or ')}`;
    return `any one of these: ${list.join(', ')}`;
  }

  if ('not' in cond) {
    const child = renderCond(cond.not, variant + 1);
    if (child === null) return null;
    return `it is not the case that ${child}`;
  }

  return renderLeaf(cond.fact, cond.op, cond.value, variant);
}

/* ------------------------------------------------------------------ */
/* Generation                                                          */
/* ------------------------------------------------------------------ */

export interface GeneratedRule {
  /** The compiled rule the text was rendered from. */
  when: Cond;
  /** The English text. */
  text: string;
  /** The fact of the first leaf (used to group the accuracy report). */
  fact: string;
  /** The operator of the first leaf. */
  op: Op;
}

/** A deterministic pseudo random generator, so the fixtures are reproducible. */
export function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const NUMERIC_OPS: Op[] = ['gt', 'gte', 'lt', 'lte'];

/** The facts that can be compared numerically. */
function numericFacts(): string[] {
  return featureKeywords().filter((keyword) => {
    const def = FEATURES.get(keyword);
    if (!def) return false;
    return (
      def.kind === 'count' ||
      def.kind === 'sum' ||
      def.kind === 'max' ||
      def.kind === 'distinct' ||
      def.kind === 'minsSince'
    );
  });
}

/** The facts whose value is a string. */
function stringFacts(): string[] {
  return [
    'event.memo',
    'event.rail',
    'event.customer.segment',
    'event.merchant.country',
    'f.last_memo',
    'f.last_out_memo',
    'f.last_reset_method',
    'f.new_device',
  ];
}

/** The facts whose value is a boolean. */
function booleanFacts(): string[] {
  return ['counterparty.is_new', 'counterparty.confirmed_fraud', 'txn.geo_is_home'];
}

const ENUM_SEGMENTS = ['ELDERLY', 'STUDENT', 'SALARIED'];
const ENUM_RAILS = ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'];

/**
 * Generate a random leaf.
 */
function randomLeaf(random: () => number, allowString: boolean, allowBoolean: boolean): Cond {
  const roll = random();

  if (allowBoolean && roll < 0.25) {
    const fact = booleanFacts()[Math.floor(random() * booleanFacts().length)];
    return { fact, op: 'eq', value: true };
  }

  if (allowString && roll < 0.5) {
    const fact = stringFacts()[Math.floor(random() * stringFacts().length)];
    const op: Op = random() < 0.5 ? 'eq' : 'neq';
    let value: string;
    if (fact === 'event.customer.segment')
      value = ENUM_SEGMENTS[Math.floor(random() * ENUM_SEGMENTS.length)];
    else if (fact === 'event.rail') value = ENUM_RAILS[Math.floor(random() * ENUM_RAILS.length)];
    else value = 'Cash';
    return { fact, op, value };
  }

  const facts = numericFacts();
  const fact = facts[Math.floor(random() * facts.length)];
  const op = NUMERIC_OPS[Math.floor(random() * NUMERIC_OPS.length)];
  const value = 1 + Math.floor(random() * 500);
  return { fact, op, value };
}

/**
 * Generate a random condition tree with a nesting depth of at most 3.
 */
function randomCond(random: () => number, depth = 0): Cond {
  if (depth >= 3 || random() < 0.6) {
    return randomLeaf(random, true, true);
  }

  const useAny = random() < 0.5;
  const size = 2 + Math.floor(random() * 2);
  const children: Cond[] = [];
  for (let index = 0; index < size; index++) {
    children.push(randomCond(random, depth + 1));
  }
  return useAny ? { any: children } : { all: children };
}

/**
 * Generate one random rule with its English text.
 */
export function generateRule(random: () => number, variant = 0): GeneratedRule | null {
  const when = randomCond(random);
  const rendered = renderCond(when, variant);
  if (rendered === null) return null;

  const outcome = OUTCOME_WORDINGS[Math.floor(random() * OUTCOME_WORDINGS.length)];
  const outcomeText = outcome.texts[Math.floor(random() * outcome.texts.length)];
  const stopText = STOP_WORDINGS[Math.floor(random() * STOP_WORDINGS.length)];

  const text = `When ${rendered}, ${outcomeText} ${stopText}.`;
  registerDeterministicFixture(text, when);

  const firstLeaf = firstLeafOf(when);
  return {
    when,
    text,
    fact: firstLeaf?.fact ?? 'unknown',
    op: firstLeaf?.op ?? 'eq',
  };
}

function firstLeafOf(cond: Cond): { fact: string; op: Op } | null {
  if ('all' in cond) return cond.all.length > 0 ? firstLeafOf(cond.all[0]) : null;
  if ('any' in cond) return cond.any.length > 0 ? firstLeafOf(cond.any[0]) : null;
  if ('not' in cond) return firstLeafOf(cond.not);
  return { fact: cond.fact, op: cond.op };
}

/**
 * Generate `count` random rules.
 */
export function generateRules(count: number, seed = 20250101): GeneratedRule[] {
  const random = makeRandom(seed);
  const out: GeneratedRule[] = [];
  let guard = 0;
  while (out.length < count && guard < count * 20) {
    guard++;
    const rule = generateRule(random, out.length);
    if (rule) out.push(rule);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const countArg = args.find((arg) => /^\d+$/.test(arg));
  const count = countArg ? Number.parseInt(countArg, 10) : 200;
  const outIndex = args.indexOf('--out');
  const outFile = outIndex >= 0 ? args[outIndex + 1] : undefined;

  const rules = generateRules(count);
  const payload = { seed: 20250101, count: rules.length, rules };
  const json = JSON.stringify(payload, null, 2);
  if (outFile) {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(outFile, json, 'utf8');
    console.log(`wrote ${rules.length} rules to ${outFile}`);
  } else {
    console.log(json);
  }
}

const invokedDirectly =
  typeof process.argv[1] === 'string' && process.argv[1].endsWith('gen-rule-texts.ts');
if (invokedDirectly) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
