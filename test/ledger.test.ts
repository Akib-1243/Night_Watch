/**
 * Ledger, capacity, verdict and pipeline-order tests (doc 05 §2).
 */

import { describe, expect, it } from 'vitest';
import { DecideService } from '../src/pipeline/service.js';
import { sessionStart, transfer, mfsCashout, TS } from './helpers.js';
import type { NightEvent } from '../src/types.js';

function service(): DecideService {
  return new DecideService();
}

/** A ruleset whose single rule matches everything and holds. */
const HOLD_RULES = {
  version: 'R-HOLD',
  default: { decision: 'APPROVE', reason: 'NONE' },
  rules: [
    {
      id: 'R-HOLD',
      priority: 10,
      enabled: true,
      text: 'Hold it for the analysts as an account takeover when the amount is at least 1 Taka.',
    },
  ],
};

const DECLINE_FREEZE_RULES = {
  version: 'R-DECLINE',
  default: { decision: 'APPROVE', reason: 'NONE' },
  rules: [
    {
      id: 'R-DECLINE',
      priority: 10,
      enabled: true,
      text: 'Decline it as an account takeover and freeze the account when the amount is at least 1 Taka.',
    },
  ],
};

function startWith(
  svc: DecideService,
  rules: unknown,
  overrides: Record<string, unknown> = {},
): Promise<unknown> {
  const start = sessionStart('S-1');
  (start.config as unknown as Record<string, unknown>)['rules'] = rules;
  Object.assign(start.config as unknown as Record<string, unknown>, overrides);
  return svc.decide(start);
}

describe('ledger', () => {
  it('credits a money-in event', async () => {
    const svc = service();
    await svc.decide(sessionStart('S-1'));

    const result = await svc.decide({
      session_id: 'S-1',
      seq: 2,
      type: 'SALARY_CREDIT',
      ts: TS(10),
      received_at: TS(10),
      customer: {
        id: 'C-1',
        segment: 'SALARIED',
        age_band: '26-35',
        account_age_days: 1460,
        last_active_days: 1,
        avg_monthly_out: 30000,
        home_geo: 'Rajshahi',
      },
      account_id: 'A-1',
      amount: 5000,
      source: 'employer',
    } as NightEvent);

    const body = result.body as { decision: string; balance_after: number; reason_codes: string[] };
    expect(body.decision).toBe('APPROVE');
    expect(body.reason_codes).toEqual(['NONE']);
    expect(body.balance_after).toBe(105000);
  });

  it('debits an approved money-out event', async () => {
    const svc = service();
    await svc.decide(sessionStart('S-1'));

    const result = await svc.decide(transfer(2, 10, 5000));
    const body = result.body as { decision: string; balance_after: number };
    expect(body.decision).toBe('APPROVE');
    expect(body.balance_after).toBe(95000);
  });

  it('declines a money-out event without enough funds and leaves the balance', async () => {
    const svc = service();
    await svc.decide(sessionStart('S-1'));

    const result = await svc.decide(transfer(2, 10, 500000));
    const body = result.body as {
      decision: string;
      reason_codes: string[];
      matched_rules: string[];
      actions: unknown[];
      balance_after: number;
    };
    expect(body.decision).toBe('DECLINE');
    expect(body.reason_codes).toEqual(['INSUFFICIENT_FUNDS']);
    expect(body.matched_rules).toEqual([]);
    expect(body.actions).toEqual([]);
    expect(body.balance_after).toBe(100000);
  });

  it('reserves the amount of a hold and releases it on a FRAUD verdict', async () => {
    const svc = service();
    await startWith(svc, HOLD_RULES);

    const held = await svc.decide(transfer(2, 10, 5000));
    const heldBody = held.body as { decision: string; balance_after: number };
    expect(heldBody.decision).toBe('HOLD');
    expect(heldBody.balance_after).toBe(95000);

    const verdict = await svc.decide({
      session_id: 'S-1',
      seq: 3,
      type: 'ANALYST_VERDICT',
      ts: TS(20),
      received_at: TS(20),
      ref_seq: 2,
      verdict: 'FRAUD',
    } as NightEvent);
    expect((verdict.body as { decision: string }).decision).toBe('ACK');

    // The reserved amount is back.
    const after = await svc.decide(transfer(4, 30, 1));
    expect((after.body as { balance_after: number }).balance_after).toBe(99999);
  });

  it('captures the amount of a hold on a LEGIT verdict', async () => {
    const svc = service();
    await startWith(svc, HOLD_RULES);

    await svc.decide(transfer(2, 10, 5000));
    await svc.decide({
      session_id: 'S-1',
      seq: 3,
      type: 'ANALYST_VERDICT',
      ts: TS(20),
      received_at: TS(20),
      ref_seq: 2,
      verdict: 'LEGIT',
    } as NightEvent);

    const after = await svc.decide(transfer(4, 30, 1));
    expect((after.body as { balance_after: number }).balance_after).toBe(94999);
  });

  it('has no money effect for a verdict on a non-HOLD event', async () => {
    const svc = service();
    await svc.decide(sessionStart('S-1'));

    await svc.decide(transfer(2, 10, 5000));
    await svc.decide({
      session_id: 'S-1',
      seq: 3,
      type: 'ANALYST_VERDICT',
      ts: TS(20),
      received_at: TS(20),
      ref_seq: 2,
      verdict: 'FRAUD',
    } as NightEvent);

    // The approved payment stays debited.
    const after = await svc.decide(transfer(4, 30, 1));
    expect((after.body as { balance_after: number }).balance_after).toBe(94999);
  });

  it('has no money effect for a verdict on an unknown or future seq', async () => {
    const svc = service();
    await svc.decide(sessionStart('S-1'));

    await svc.decide({
      session_id: 'S-1',
      seq: 2,
      type: 'ANALYST_VERDICT',
      ts: TS(20),
      received_at: TS(20),
      ref_seq: 99,
      verdict: 'FRAUD',
    } as NightEvent);

    const after = await svc.decide(transfer(3, 30, 1000));
    expect((after.body as { balance_after: number }).balance_after).toBe(99000);
  });

  it('ignores a repeated verdict', async () => {
    const svc = service();
    await startWith(svc, HOLD_RULES);

    await svc.decide(transfer(2, 10, 5000));
    const verdict = {
      session_id: 'S-1',
      seq: 3,
      type: 'ANALYST_VERDICT',
      ts: TS(20),
      received_at: TS(20),
      ref_seq: 2,
      verdict: 'FRAUD',
    } as NightEvent;
    await svc.decide(verdict);
    await svc.decide({ ...verdict, seq: 4, ts: TS(25), received_at: TS(25) } as NightEvent);

    const after = await svc.decide(transfer(5, 30, 1));
    // The amount was released once, not twice.
    expect((after.body as { balance_after: number }).balance_after).toBe(99999);
  });

  it('blocks later money-out of a frozen account but still credits money in', async () => {
    const svc = service();
    await startWith(svc, DECLINE_FREEZE_RULES);

    const declined = await svc.decide(transfer(2, 10, 5000));
    const declinedBody = declined.body as { decision: string; actions: unknown[] };
    expect(declinedBody.decision).toBe('DECLINE');
    expect(declinedBody.actions).toEqual([{ type: 'FREEZE', account_id: 'A-1' }]);

    const later = await svc.decide(transfer(3, 20, 1000));
    const laterBody = later.body as { decision: string; reason_codes: string[]; actions: unknown[] };
    expect(laterBody.decision).toBe('DECLINE');
    expect(laterBody.reason_codes).toEqual(['ACCOUNT_FROZEN']);
    expect(laterBody.actions).toEqual([]);
  });

  it('credits the receiver of an approved INTERNAL transfer at once', async () => {
    const svc = service();
    await svc.decide(sessionStart('S-1'));

    await svc.decide(
      transfer(2, 10, 5000, {
        rail: 'INTERNAL',
        counterparty: {
          account_id: 'A-2',
          bank: 'Eastern Bank',
          name: 'Other',
          first_seen: null,
        },
      }),
    );

    // A-2 received the money: its balance is 55000.
    const result = await svc.decide(
      transfer(3, 20, 1, {
        account_id: 'A-2',
        customer: {
          id: 'C-2',
          segment: 'SALARIED',
          age_band: '26-35',
          account_age_days: 1460,
          last_active_days: 1,
          avg_monthly_out: 30000,
          home_geo: 'Rajshahi',
        },
        counterparty: {
          account_id: 'X-9',
          bank: 'Eastern Bank',
          name: 'Other',
          first_seen: null,
        },
      }),
    );
    expect((result.body as { balance_after: number }).balance_after).toBe(55000 - 1);
  });
});

describe('hold capacity', () => {
  it('converts a hold to an approval when the hour capacity is used up', async () => {
    const svc = service();
    await startWith(svc, HOLD_RULES, { hold_capacity_per_hour: 1 });

    const first = await svc.decide(transfer(2, 10, 5000));
    expect((first.body as { decision: string }).decision).toBe('HOLD');

    const second = await svc.decide(transfer(3, 20, 5000));
    const body = second.body as { decision: string; reason_codes: string[]; matched_rules: string[] };
    expect(body.decision).toBe('APPROVE');
    expect(body.reason_codes).toEqual(['HOLD_CAPACITY_EXCEEDED']);
    // The matched rules stay the same.
    expect(body.matched_rules).toEqual(['R-HOLD']);
  });

  it('starts a new capacity bucket in the next Dhaka hour', async () => {
    const svc = service();
    await startWith(svc, HOLD_RULES, { hold_capacity_per_hour: 1 });

    await svc.decide(transfer(2, 10, 5000)); // 23:10
    const second = await svc.decide(transfer(3, 20, 5000)); // 23:20 - same hour
    expect((second.body as { decision: string }).decision).toBe('APPROVE');

    // 00:05 the next day is a new hour bucket.
    const third = await svc.decide(
      transfer(4, 5, 5000, {
        ts: '2026-12-11T00:05:00+06:00',
        received_at: '2026-12-11T00:05:00+06:00',
      }),
    );
    expect((third.body as { decision: string }).decision).toBe('HOLD');
  });
});

describe('pipeline order', () => {
  it('answers a frozen account before the funds check', async () => {
    const svc = service();
    await startWith(svc, DECLINE_FREEZE_RULES);

    await svc.decide(transfer(2, 10, 5000)); // freezes the account

    // The balance is still 100000, so the funds check would pass; the frozen
    // check must win.
    const later = await svc.decide(transfer(3, 20, 1000));
    expect((later.body as { reason_codes: string[] }).reason_codes).toEqual(['ACCOUNT_FROZEN']);
  });

  it('answers the funds check before the rule engine', async () => {
    const svc = service();
    await startWith(svc, HOLD_RULES);

    const result = await svc.decide(transfer(2, 10, 500000));
    const body = result.body as { decision: string; reason_codes: string[]; matched_rules: string[] };
    expect(body.reason_codes).toEqual(['INSUFFICIENT_FUNDS']);
    // The rule would have matched, but the funds check comes first.
    expect(body.matched_rules).toEqual([]);
  });

  it('freezes only after the capacity step', async () => {
    const svc = service();
    await startWith(svc, DECLINE_FREEZE_RULES, { hold_capacity_per_hour: 0 });

    const result = await svc.decide(transfer(2, 10, 5000));
    const body = result.body as { decision: string; actions: unknown[] };
    expect(body.decision).toBe('DECLINE');
    expect(body.actions).toEqual([{ type: 'FREEZE', account_id: 'A-1' }]);
  });

  it('keeps the money of a declined event untouched', async () => {
    const svc = service();
    await startWith(svc, DECLINE_FREEZE_RULES);

    await svc.decide(transfer(2, 10, 5000));
    const later = await svc.decide(mfsCashout(3, 20, 1000));
    expect((later.body as { balance_after: number }).balance_after).toBe(100000);
  });
});
