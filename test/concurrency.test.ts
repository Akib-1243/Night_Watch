/**
 * Concurrency tests (doc 05 §2, "concurrency" row).
 *
 * 30 parallel withdrawals on one account must approve exactly as many as the
 * balance allows - no double-spend. Parallel sessions must stay isolated.
 */

import { describe, expect, it } from 'vitest';
import { DecideService } from '../src/pipeline/service.js';
import { sessionStart, transfer } from './helpers.js';

describe('concurrency', () => {
  it('approves exactly k of 30 parallel withdrawals on one account', async () => {
    const svc = new DecideService();

    // A balance that allows exactly 3 withdrawals of 1000.
    const start = sessionStart('S-1');
    (start.config as unknown as Record<string, unknown>)['accounts'] = [
      { account_id: 'A-1', customer_id: 'C-1', balance: 3000 },
    ];
    await svc.decide(start);

    const requests = Array.from({ length: 30 }, (_, index) =>
      svc.decide(transfer(index + 2, 10 + index, 1000)),
    );
    const results = await Promise.all(requests);

    const approved = results.filter(
      (result) => (result.body as { decision?: string }).decision === 'APPROVE',
    );
    const declined = results.filter(
      (result) => (result.body as { decision?: string }).decision === 'DECLINE',
    );

    expect(approved).toHaveLength(3);
    expect(declined).toHaveLength(27);

    // The balance never goes negative.
    for (const result of results) {
      const balance = (result.body as { balance_after?: number }).balance_after;
      if (balance !== undefined) expect(balance).toBeGreaterThanOrEqual(0);
    }
  });

  it('keeps parallel sessions isolated', async () => {
    const svc = new DecideService();

    for (const id of ['S-A', 'S-B', 'S-C']) {
      const start = sessionStart(id);
      (start.config as unknown as Record<string, unknown>)['accounts'] = [
        { account_id: 'A-1', customer_id: 'C-1', balance: 10000 },
      ];
      await svc.decide(start);
    }

    const results = await Promise.all([
      svc.decide(transfer(2, 10, 1000, { session_id: 'S-A' })),
      svc.decide(transfer(2, 10, 2000, { session_id: 'S-B' })),
      svc.decide(transfer(2, 10, 3000, { session_id: 'S-C' })),
    ]);

    expect((results[0].body as { balance_after: number }).balance_after).toBe(9000);
    expect((results[1].body as { balance_after: number }).balance_after).toBe(8000);
    expect((results[2].body as { balance_after: number }).balance_after).toBe(7000);
  });

  it('does not double-spend when 30 parallel requests hit one account', async () => {
    const svc = new DecideService();
    const start = sessionStart('S-1');
    (start.config as unknown as Record<string, unknown>)['accounts'] = [
      { account_id: 'A-1', customer_id: 'C-1', balance: 10000 },
    ];
    await svc.decide(start);

    // 30 parallel requests of 1000 on a balance of 10000: exactly 10 fit.
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        svc.decide(transfer(index + 2, 10 + index, 1000)),
      ),
    );
    const approved = results.filter(
      (result) => (result.body as { decision?: string }).decision === 'APPROVE',
    );
    expect(approved).toHaveLength(10);
  });
});
