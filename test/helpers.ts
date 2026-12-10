/**
 * Shared test fixtures.
 *
 * The helpers here build the small, exact events the test matrix of doc 05
 * §2 needs. Every timestamp is `YYYY-MM-DDTHH:MM:SS+06:00` (Bangladesh time,
 * doc 01 §3).
 */

import type { NightEvent } from '../src/types.js';

export const TS = (minute: number, second = 0): string => {
  const mm = String(minute).padStart(2, '0');
  const ss = String(second).padStart(2, '0');
  return `2026-12-10T23:${mm}:${ss}+06:00`;
};

export const CUSTOMER = {
  id: 'C-1',
  segment: 'SALARIED',
  age_band: '26-35',
  account_age_days: 1460,
  last_active_days: 1,
  avg_monthly_out: 30000,
  home_geo: 'Rajshahi',
};

export const ACCOUNT_ID = 'A-1';

/** A minimal but valid ruleset: one rule that never matches. */
export const RULES = {
  version: 'R-TEST',
  default: { decision: 'APPROVE' as const, reason: 'NONE' as const },
  rules: [
    {
      id: 'R-NEVER',
      priority: 10,
      enabled: true,
      text: 'Approve it with no fraud reason when nothing else holds.',
    },
  ],
};

export function sessionStart(
  sessionId = 'S-1',
  overrides: Partial<NightEvent> = {},
): NightEvent {
  return {
    session_id: sessionId,
    seq: 1,
    type: 'SESSION_START',
    ts: TS(0),
    received_at: TS(0),
    config: {
      night_start: TS(0),
      night_end: TS(59),
      hold_capacity_per_hour: 2,
      gap_timeout_ms: 1500,
      accounts: [
        { account_id: ACCOUNT_ID, customer_id: 'C-1', balance: 100000 },
        { account_id: 'A-2', customer_id: 'C-2', balance: 50000 },
      ],
      rules: RULES,
    },
    ...overrides,
  } as NightEvent;
}

export function login(
  seq: number,
  minute: number,
  success = false,
  overrides: Partial<NightEvent> = {},
): NightEvent {
  return {
    session_id: 'S-1',
    seq,
    type: 'LOGIN',
    ts: TS(minute),
    received_at: TS(minute),
    customer: { ...CUSTOMER },
    device_id: 'D-1',
    geo: 'Dhaka',
    success,
    ...overrides,
  } as NightEvent;
}

export function transfer(
  seq: number,
  minute: number,
  amount: number,
  overrides: Partial<NightEvent> = {},
): NightEvent {
  return {
    session_id: 'S-1',
    seq,
    type: 'TRANSFER',
    ts: TS(minute),
    received_at: TS(minute),
    customer: { ...CUSTOMER },
    account_id: ACCOUNT_ID,
    amount,
    rail: 'NPSB',
    device_id: 'D-1',
    geo: 'Dhaka',
    counterparty: {
      account_id: 'X-1',
      bank: 'Eastern Bank',
      name: 'Somebody',
      first_seen: null,
    },
    memo: 'hello',
    ...overrides,
  } as NightEvent;
}

export function mfsCashout(
  seq: number,
  minute: number,
  amount: number,
  overrides: Partial<NightEvent> = {},
): NightEvent {
  return {
    session_id: 'S-1',
    seq,
    type: 'MFS_CASHOUT',
    ts: TS(minute),
    received_at: TS(minute),
    customer: { ...CUSTOMER },
    account_id: ACCOUNT_ID,
    amount,
    agent_id: 'AG-1',
    geo: 'Dhaka',
    memo: 'cash',
    ...overrides,
  } as NightEvent;
}

/** Build an event with a free-form type, for validation tests. */
export function rawEvent(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    session_id: 'S-1',
    seq: 1,
    type: 'LOGIN',
    ts: TS(0),
    received_at: TS(0),
    customer: { ...CUSTOMER },
    device_id: 'D-1',
    geo: 'Dhaka',
    success: false,
    ...overrides,
  };
}
