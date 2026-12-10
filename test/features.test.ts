/**
 * Feature registry tests (doc 05 §2, "features" row; doc 04 §"Unit tests").
 *
 * For each family the tests cover: the window boundary (exactly t-W and t),
 * just outside the window, a wrong key, the current-event inclusion rule, the
 * empty value, a declined earlier event still counting, and a feature read by
 * a rule introduced via RULES_UPDATE seeing pre-update history.
 */

import { describe, expect, it } from 'vitest';
import { computeFeature, computeFeatures } from '../src/rules/features/compute.js';
import { FEATURES } from '../src/rules/features/registry.js';
import { History } from '../src/session/history.js';
import { parseTs } from '../src/util/time.js';
import type { NightEvent } from '../src/types.js';
import { CUSTOMER, TS } from './helpers.js';

function def(keyword: string) {
  const found = FEATURES.get(keyword);
  if (!found) throw new Error(`unknown feature ${keyword}`);
  return found;
}

function at(minute: number): number {
  const ts = parseTs(TS(minute));
  if (ts === null) throw new Error('bad ts');
  return ts;
}

function transferEvent(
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
    account_id: 'A-1',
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

function loginEvent(
  seq: number,
  minute: number,
  success: boolean,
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

function historyOf(events: NightEvent[]): History {
  const history = new History();
  for (const event of events) {
    const ts = parseTs(event.ts);
    history.push(event.seq, event.type, ts === null ? 0 : ts, event);
  }
  return history;
}

describe('feature registry', () => {
  it('has an entry for every documented feature keyword', () => {
    // The closed set of windows of doc 04.
    for (const window of [20, 30, 45, 60]) {
      expect(FEATURES.has(`f.failed_logins_${window}m`)).toBe(true);
    }
    for (const window of [10, 15, 20, 25, 30]) {
      expect(FEATURES.has(`f.out_count_${window}m`)).toBe(true);
    }
    for (const window of [15, 30, 60, 90]) {
      expect(FEATURES.has(`f.out_sum_${window}m`)).toBe(true);
    }
    expect(FEATURES.has('f.out_sum_30m_inc')).toBe(true);
    expect(FEATURES.has('f.mins_since_sim_swap')).toBe(true);
    expect(FEATURES.has('f.last_memo')).toBe(true);
  });

  it('counts a window boundary inclusively at exactly t-W and at t', () => {
    // The current event is at minute 30; the window is 10 minutes.
    const current = transferEvent(5, 30, 100);
    const history = historyOf([
      transferEvent(2, 20, 100), // exactly t-W
      transferEvent(3, 30, 100), // exactly t (a past event with the same ts)
    ]);
    const value = computeFeature(def('f.out_count_10m'), {
      event: current,
      now: at(30),
      history,
    });
    expect(value).toBe(2);
  });

  it('does not count an event just outside the window', () => {
    const current = transferEvent(5, 30, 100);
    const history = historyOf([transferEvent(2, 19, 100)]); // 11 minutes before
    const value = computeFeature(def('f.out_count_10m'), {
      event: current,
      now: at(30),
      history,
    });
    expect(value).toBe(0);
  });

  it('does not count a past event with a different key', () => {
    const current = transferEvent(5, 30, 100, { account_id: 'A-2' });
    const history = historyOf([transferEvent(2, 25, 100, { account_id: 'A-1' })]);
    const value = computeFeature(def('f.out_count_10m'), {
      event: current,
      now: at(30),
      history,
    });
    expect(value).toBe(0);
  });

  it('does not count the current event unless includeCurrent is set', () => {
    const current = transferEvent(5, 30, 100);

    const withoutCurrent = computeFeature(def('f.out_count_10m'), {
      event: current,
      now: at(30),
      history: historyOf([]),
    });
    expect(withoutCurrent).toBe(0);

    const withCurrent = computeFeature(def('f.out_sum_30m_inc'), {
      event: current,
      now: at(30),
      history: historyOf([]),
    });
    expect(withCurrent).toBe(100);
  });

  it('returns the empty value when nothing counts', () => {
    const current = transferEvent(5, 30, 100);
    expect(
      computeFeature(def('f.out_count_10m'), { event: current, now: at(30), history: historyOf([]) }),
    ).toBe(0);
    expect(
      computeFeature(def('f.out_sum_15m'), { event: current, now: at(30), history: historyOf([]) }),
    ).toBe(0);
    expect(
      computeFeature(def('f.out_sum_30m_inc'), { event: current, now: at(30), history: historyOf([]) }),
    ).toBe(100); // the current event counts for the "including this" variant
    // A max feature is missing when there is nothing to maximise.
    expect(
      computeFeature(def('f.card_max_30m'), { event: current, now: at(30), history: historyOf([]) }),
    ).toBeUndefined();
  });

  it('counts a declined or held earlier event', () => {
    // The history holds every processed event, whatever its decision was.
    const current = transferEvent(5, 30, 100);
    const history = historyOf([
      transferEvent(2, 25, 500), // this one was declined in the night
      transferEvent(3, 28, 500), // this one was held
    ]);
    const value = computeFeature(def('f.out_count_10m'), {
      event: current,
      now: at(30),
      history,
    });
    expect(value).toBe(2);
  });

  it('counts only failed logins for the failed-login features', () => {
    const current = loginEvent(5, 30, true);
    const history = historyOf([
      loginEvent(2, 25, false),
      loginEvent(3, 28, true),
      loginEvent(4, 29, false),
    ]);
    const value = computeFeature(def('f.failed_logins_45m'), {
      event: current,
      now: at(30),
      history,
    });
    expect(value).toBe(2);
  });

  it('sums the amounts of the window', () => {
    const current = transferEvent(5, 30, 100);
    const history = historyOf([
      transferEvent(2, 25, 500),
      transferEvent(3, 28, 700),
    ]);
    const value = computeFeature(def('f.out_sum_30m'), {
      event: current,
      now: at(30),
      history,
    });
    expect(value).toBe(1200);
  });

  it('takes the maximum amount of the window', () => {
    const current = transferEvent(5, 30, 100);
    const history = historyOf([
      transferEvent(2, 25, 500),
      transferEvent(3, 28, 700),
    ]);
    const value = computeFeature(def('f.tr_max_60m'), {
      event: current,
      now: at(30),
      history,
    });
    expect(value).toBe(700);
  });

  it('counts distinct values by type', () => {
    // f.senders_15m is a distinct count of the account_id of the TRANSFERs to
    // the same counterparty, and it includes the current event.
    const current = transferEvent(5, 30, 100, {
      counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null },
    });
    const history = historyOf([
      transferEvent(2, 25, 100, {
        counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null },
      }),
      transferEvent(3, 28, 100, {
        counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null },
      }),
      transferEvent(4, 29, 100, {
        counterparty: { account_id: 'X-2', bank: 'B', name: 'N', first_seen: null },
      }),
    ]);
    const value = computeFeature(def('f.senders_15m'), {
      event: current,
      now: at(30),
      history,
    });
    // The key is the counterparty, so only the two transfers to X-1 count,
    // and both have the same account_id: one distinct value.
    expect(value).toBe(1);
  });

  it('measures the minutes since the last SIM swap', () => {
    const current = transferEvent(5, 30, 100);
    const simSwap: NightEvent = {
      session_id: 'S-1',
      seq: 2,
      type: 'SIM_SWAP',
      ts: TS(15),
      received_at: TS(15),
      customer: { ...CUSTOMER },
    } as NightEvent;
    const value = computeFeature(def('f.mins_since_sim_swap'), {
      event: current,
      now: at(30),
      history: historyOf([simSwap]),
    });
    expect(value).toBe(15);
  });

  it('is missing when the current event has no value at the key', () => {
    // A LOGIN has no account_id, so an account-keyed feature is missing.
    const current = loginEvent(5, 30, false);
    const value = computeFeature(def('f.out_count_10m'), {
      event: current,
      now: at(30),
      history: historyOf([]),
    });
    expect(value).toBeUndefined();
  });

  it('takes the latest earlier event for a last feature, without falling back', () => {
    const current = transferEvent(5, 30, 100);
    const history = historyOf([
      transferEvent(2, 25, 100, { memo: 'first' }),
      transferEvent(3, 28, 100, { memo: null }),
    ]);
    const value = computeFeature(def('f.last_memo'), {
      event: current,
      now: at(30),
      history,
    });
    // The latest event has a null memo: the value is missing, not 'first'.
    expect(value).toBeUndefined();
  });

  it('lists a feature as null in the facts output when it is missing', () => {
    const current = transferEvent(5, 30, 100);
    const facts = computeFeatures(['f.out_count_10m', 'f.card_max_30m'], {
      event: current,
      now: at(30),
      history: historyOf([]),
    });
    expect(facts['f.out_count_10m']).toBe(0);
    expect(facts['f.card_max_30m']).toBeNull();
  });

  it('sees the history from before a RULES_UPDATE', () => {
    // The history holds every processed event of the night, whatever the
    // ruleset was at the time.
    const current = transferEvent(5, 30, 100);
    const history = historyOf([transferEvent(2, 25, 500)]);
    const value = computeFeature(def('f.out_count_10m'), {
      event: current,
      now: at(30),
      history,
    });
    expect(value).toBe(1);
  });
});
