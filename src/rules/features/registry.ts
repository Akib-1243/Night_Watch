/**
 * Declarative feature registry (doc 04).
 *
 * Every feature of the contest is a row of data here. The generic computer in
 * `compute.ts` reads these definitions - there are no hand-written feature
 * functions.
 */

import type { EventType } from '../../types.js';

export type FeatureKind =
  | 'count'
  | 'sum'
  | 'max'
  | 'distinct'
  | 'last'
  | 'minsSince';

export interface FeatureDef {
  /** The keyword the rule reads, e.g. `f.out_count_10m`. */
  keyword: string;
  kind: FeatureKind;
  /** Event types that can contribute. */
  types: EventType[];
  /**
   * The key the current event and the past event must share
   * (`account_id`, `customer.id`, `card_id`, `device_id`,
   * `counterparty.account_id`).
   */
  key: string;
  /** Window in minutes; undefined means "no window" (last / minsSince). */
  windowMin?: number;
  /** Field summed / maxed / distincted / taken from the last event. */
  field?: string;
  /** Optional predicate on the event. */
  filter?: { field: string; op: 'eq' | 'gte' | 'lte'; value: unknown };
  /** Whether the current event counts too. */
  includeCurrent?: boolean;
  /** Value when nothing counts (`empty`). `null` means "missing". */
  empty: number | null;
}

function out4(): EventType[] {
  return ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];
}

const FAILED_LOGIN_FILTER = { field: 'success', op: 'eq' as const, value: false };

/**
 * Build the registry. Windowed keyword families (`{N}`) are expanded here so
 * the set of legal windows is closed and explicit.
 */
function buildRegistry(): Map<string, FeatureDef> {
  const defs: FeatureDef[] = [];

  // --- count / sum / max / distinct -------------------------------------
  defs.push({
    keyword: 'f.agents_90m',
    kind: 'distinct',
    field: 'agent_id',
    types: ['MFS_CASHOUT'],
    key: 'account_id',
    windowMin: 90,
    includeCurrent: true,
    empty: 0,
  });
  defs.push({
    keyword: 'f.bills_20m',
    kind: 'count',
    types: ['BILL_PAY'],
    key: 'account_id',
    windowMin: 20,
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.card_30m',
    kind: 'count',
    types: ['CARD_TXN'],
    key: 'card_id',
    windowMin: 30,
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.card_cnt_5m',
    kind: 'count',
    types: ['CARD_TXN'],
    key: 'card_id',
    windowMin: 5,
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.card_count_10m',
    kind: 'count',
    types: ['CARD_TXN'],
    key: 'card_id',
    windowMin: 10,
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.card_txn_15m',
    kind: 'count',
    types: ['CARD_TXN'],
    key: 'card_id',
    windowMin: 15,
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.card_max_120m',
    kind: 'max',
    field: 'amount',
    types: ['CARD_TXN'],
    key: 'card_id',
    windowMin: 120,
    includeCurrent: true,
    empty: null,
  });
  defs.push({
    keyword: 'f.card_max_30m',
    kind: 'max',
    field: 'amount',
    types: ['CARD_TXN'],
    key: 'card_id',
    windowMin: 30,
    includeCurrent: false,
    empty: null,
  });
  defs.push({
    keyword: 'f.cash_count_60m',
    kind: 'count',
    types: ['MFS_CASHOUT'],
    key: 'customer.id',
    windowMin: 60,
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.cash_max_45m',
    kind: 'max',
    field: 'amount',
    types: ['MFS_CASHOUT'],
    key: 'account_id',
    windowMin: 45,
    includeCurrent: false,
    empty: null,
  });
  defs.push({
    keyword: 'f.cashouts_10m',
    kind: 'count',
    types: ['MFS_CASHOUT'],
    key: 'account_id',
    windowMin: 10,
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.cp_senders_30m',
    kind: 'distinct',
    field: 'account_id',
    types: ['TRANSFER'],
    key: 'counterparty.account_id',
    windowMin: 30,
    includeCurrent: true,
    empty: 0,
  });
  defs.push({
    keyword: 'f.cust_amt_60m',
    kind: 'sum',
    field: 'amount',
    types: ['TRANSFER', 'LOGIN'],
    key: 'customer.id',
    windowMin: 60,
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.dev_big_60m',
    kind: 'count',
    types: ['TRANSFER', 'MFS_CASHOUT'],
    key: 'device_id',
    windowMin: 60,
    filter: { field: 'amount', op: 'gte', value: 10000 },
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.dev_fail_30m',
    kind: 'count',
    types: ['LOGIN'],
    key: 'device_id',
    windowMin: 30,
    filter: FAILED_LOGIN_FILTER,
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.dev_people_60m',
    kind: 'distinct',
    field: 'customer.id',
    types: ['LOGIN', 'TRANSFER'],
    key: 'device_id',
    windowMin: 60,
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.devices_60m',
    kind: 'distinct',
    field: 'device_id',
    types: ['LOGIN'],
    key: 'customer.id',
    windowMin: 60,
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.failed_25m',
    kind: 'count',
    types: ['LOGIN'],
    key: 'customer.id',
    windowMin: 25,
    filter: FAILED_LOGIN_FILTER,
    includeCurrent: false,
    empty: 0,
  });
  for (const window of [20, 30, 45, 60]) {
    defs.push({
      keyword: `f.failed_logins_${window}m`,
      kind: 'count',
      types: ['LOGIN'],
      key: 'customer.id',
      windowMin: window,
      filter: FAILED_LOGIN_FILTER,
      includeCurrent: false,
      empty: 0,
    });
  }
  defs.push({
    keyword: 'f.out_cnt_60m',
    kind: 'count',
    types: out4(),
    key: 'account_id',
    windowMin: 60,
    includeCurrent: false,
    empty: 0,
  });
  for (const window of [10, 15, 20, 25, 30]) {
    defs.push({
      keyword: `f.out_count_${window}m`,
      kind: 'count',
      types: out4(),
      key: 'account_id',
      windowMin: window,
      includeCurrent: false,
      empty: 0,
    });
  }
  defs.push({
    keyword: 'f.out_new_sum_90m',
    kind: 'sum',
    field: 'amount',
    types: ['TRANSFER'],
    key: 'account_id',
    windowMin: 90,
    filter: { field: 'counterparty.first_seen', op: 'eq', value: null },
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.out_sum_30m_inc',
    kind: 'sum',
    field: 'amount',
    types: out4(),
    key: 'account_id',
    windowMin: 30,
    includeCurrent: true,
    empty: 0,
  });
  for (const window of [15, 30, 60, 90]) {
    defs.push({
      keyword: `f.out_sum_${window}m`,
      kind: 'sum',
      field: 'amount',
      types: out4(),
      key: 'account_id',
      windowMin: window,
      includeCurrent: false,
      empty: 0,
    });
  }
  defs.push({
    keyword: 'f.payers_60m',
    kind: 'distinct',
    field: 'account_id',
    types: ['TRANSFER'],
    key: 'counterparty.account_id',
    windowMin: 60,
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.senders_15m',
    kind: 'distinct',
    field: 'account_id',
    types: ['TRANSFER'],
    key: 'counterparty.account_id',
    windowMin: 15,
    includeCurrent: true,
    empty: 0,
  });
  defs.push({
    keyword: 'f.senders_to_cp_60m',
    kind: 'distinct',
    field: 'account_id',
    types: ['TRANSFER'],
    key: 'counterparty.account_id',
    windowMin: 60,
    includeCurrent: true,
    empty: 0,
  });
  defs.push({
    keyword: 'f.small_card_10m',
    kind: 'count',
    types: ['CARD_TXN'],
    key: 'card_id',
    windowMin: 10,
    filter: { field: 'amount', op: 'lte', value: 100 },
    includeCurrent: false,
    empty: 0,
  });
  defs.push({
    keyword: 'f.tr_max_60m',
    kind: 'max',
    field: 'amount',
    types: ['TRANSFER'],
    key: 'account_id',
    windowMin: 60,
    includeCurrent: false,
    empty: null,
  });

  // --- last value / minutes since (no window) ---------------------------
  defs.push({
    keyword: 'f.last_memo',
    kind: 'last',
    field: 'memo',
    types: ['TRANSFER'],
    key: 'account_id',
    empty: null,
  });
  defs.push({
    keyword: 'f.last_out_memo',
    kind: 'last',
    field: 'memo',
    types: ['TRANSFER', 'MFS_CASHOUT'],
    key: 'account_id',
    empty: null,
  });
  defs.push({
    keyword: 'f.last_reset_method',
    kind: 'last',
    field: 'method',
    types: ['PASSWORD_RESET'],
    key: 'customer.id',
    empty: null,
  });
  defs.push({
    keyword: 'f.new_device',
    kind: 'last',
    field: 'new_device_id',
    types: ['DEVICE_CHANGE'],
    key: 'customer.id',
    empty: null,
  });
  defs.push({
    keyword: 'f.mins_since_device_change',
    kind: 'minsSince',
    types: ['DEVICE_CHANGE'],
    key: 'customer.id',
    empty: null,
  });
  defs.push({
    keyword: 'f.mins_since_fail',
    kind: 'minsSince',
    types: ['LOGIN'],
    key: 'customer.id',
    filter: FAILED_LOGIN_FILTER,
    empty: null,
  });
  defs.push({
    keyword: 'f.mins_since_login',
    kind: 'minsSince',
    types: ['LOGIN'],
    key: 'customer.id',
    filter: { field: 'success', op: 'eq', value: true },
    empty: null,
  });
  defs.push({
    keyword: 'f.mins_since_out',
    kind: 'minsSince',
    types: out4(),
    key: 'account_id',
    empty: null,
  });
  defs.push({
    keyword: 'f.mins_since_reset',
    kind: 'minsSince',
    types: ['PASSWORD_RESET'],
    key: 'customer.id',
    empty: null,
  });
  defs.push({
    keyword: 'f.mins_since_sim_swap',
    kind: 'minsSince',
    types: ['SIM_SWAP'],
    key: 'customer.id',
    empty: null,
  });

  const map = new Map<string, FeatureDef>();
  for (const def of defs) map.set(def.keyword, def);
  return map;
}

export const FEATURES: Map<string, FeatureDef> = buildRegistry();

export function isFeatureKeyword(keyword: string): boolean {
  return FEATURES.has(keyword);
}

/** All legal feature keywords (used for the compiler's allow-list). */
export function featureKeywords(): string[] {
  return [...FEATURES.keys()];
}
