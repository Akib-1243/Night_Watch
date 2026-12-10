/**
 * Built-in facts (doc 03 §3, Rule Language §1.5).
 *
 * `event.*` paths and the built-ins. Anything the keyword table does not
 * define is missing.
 */

import type { NightEvent } from '../types.js';
import { isMoneyOut } from '../types.js';
import { readField } from '../session/history.js';
import { dhakaHour, dhakaDaysSince, wholeMinutesBetween } from '../util/time.js';

export interface BuiltinContext {
  event: NightEvent;
  now: number;
  /** Available balance of the event's account just before this event. */
  balanceBefore: number;
  /** Confirmed fraud payee account ids of the night. */
  fraudPayees: Set<string>;
  /** Latest BENEFICIARY_ADD per (customerId, beneficiaryAccountId). */
  beneficiaryAdds: Map<string, number>;
}

/** Read a dotted path out of the current event; absent or null => missing. */
export function readEventPath(event: NightEvent, path: string): unknown {
  const value = readField(event, path);
  if (value === undefined || value === null) return undefined;
  return value;
}

/**
 * Compute one built-in fact. Returns `undefined` when it is missing.
 */
export function computeBuiltin(keyword: string, ctx: BuiltinContext): unknown {
  const { event, now } = ctx;

  switch (keyword) {
    case 'account.balance':
      if (!isMoneyOut(event.type)) return undefined;
      return ctx.balanceBefore;

    case 'txn.hour':
      if (!isMoneyOut(event.type)) return undefined;
      return dhakaHour(now);

    case 'txn.geo_is_home': {
      if (!isMoneyOut(event.type)) return undefined;
      const geo = readEventPath(event, 'geo');
      const homeGeo = readEventPath(event, 'customer.home_geo');
      if (geo === undefined || homeGeo === undefined) return undefined;
      return geo === homeGeo;
    }

    case 'txn.amount_pct_of_monthly_avg': {
      if (!isMoneyOut(event.type)) return undefined;
      const amount = readEventPath(event, 'amount');
      const avg = readEventPath(event, 'customer.avg_monthly_out');
      if (typeof amount !== 'number' || typeof avg !== 'number') return undefined;
      return Math.floor((amount * 100) / Math.max(1, avg));
    }

    case 'counterparty.is_new': {
      if (event.type !== 'TRANSFER') return undefined;
      const counterparty = event.counterparty;
      if (!counterparty) return undefined;
      if (!Object.prototype.hasOwnProperty.call(counterparty, 'first_seen')) return undefined;
      return counterparty.first_seen === null;
    }

    case 'counterparty.first_seen_days': {
      if (event.type !== 'TRANSFER') return undefined;
      const counterparty = event.counterparty;
      if (!counterparty) return undefined;
      const firstSeen = counterparty.first_seen;
      if (firstSeen === null || firstSeen === undefined) return undefined;
      const days = dhakaDaysSince(now, firstSeen);
      return days === null ? undefined : days;
    }

    case 'counterparty.confirmed_fraud': {
      if (event.type !== 'TRANSFER') return undefined;
      const counterparty = event.counterparty;
      if (!counterparty) return undefined;
      return ctx.fraudPayees.has(counterparty.account_id);
    }

    case 'counterparty.mins_since_beneficiary_add': {
      if (event.type !== 'TRANSFER') return undefined;
      const counterparty = event.counterparty;
      if (!counterparty) return undefined;
      const customerId = event.customer?.id;
      if (customerId === undefined) return undefined;
      const key = `${customerId}|${counterparty.account_id}`;
      const addedAt = ctx.beneficiaryAdds.get(key);
      if (addedAt === undefined) return undefined;
      return wholeMinutesBetween(addedAt, now);
    }

    default:
      return undefined;
  }
}

/** The built-in fact keywords (doc 03 §3). */
export const BUILTIN_FACTS = [
  'account.balance',
  'txn.hour',
  'txn.geo_is_home',
  'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new',
  'counterparty.first_seen_days',
  'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
];

export function isBuiltinFact(keyword: string): boolean {
  return BUILTIN_FACTS.includes(keyword);
}
