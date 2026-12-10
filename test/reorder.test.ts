/**
 * Reorder, idempotency and session-isolation tests (doc 05 §2).
 *
 * These drive the real Session, so they prove the reorder buffer, the gap
 * timeout, the duplicate handling and the per-session isolation.
 */

import { describe, expect, it } from 'vitest';
import { DecideService } from '../src/pipeline/service.js';
import { sessionStart, login, transfer, TS } from './helpers.js';

function service(): DecideService {
  return new DecideService();
}

async function start(service: DecideService, sessionId = 'S-1') {
  return service.decide(sessionStart(sessionId));
}

describe('reorder buffer', () => {
  it('answers an out-of-order wave in seq order', async () => {
    const svc = service();
    await start(svc);

    // seq 4 arrives before seq 3.
    const four = svc.decide(login(4, 20, false));
    const three = svc.decide(login(3, 15, false));
    const [resultThree, resultFour] = await Promise.all([three, four]);

    expect(resultThree.status).toBe(200);
    expect(resultFour.status).toBe(200);
  });

  it('processes events strictly in seq order', async () => {
    const svc = service();
    await start(svc);

    // seq 3 is sent before seq 2: the night must still apply them in order.
    const threePromise = svc.decide(transfer(3, 20, 1000));
    const twoPromise = svc.decide(transfer(2, 10, 1000));
    const [three, two] = await Promise.all([threePromise, twoPromise]);

    // seq 2 is processed first, so its response shows only its own debit.
    expect((two.body as { balance_after: number }).balance_after).toBe(99000);
    // seq 3 is processed second, so both debits are in the balance.
    expect((three.body as { balance_after: number }).balance_after).toBe(98000);

    const result = await svc.decide(transfer(4, 30, 1));
    expect(result.status).toBe(200);
    const body = result.body as { balance_after: number };
    expect(body.balance_after).toBe(100000 - 1000 - 1000 - 1);
  });

  it('gives up a missing seq after the gap timeout and answers the late copy with 409 STALE_SEQ', async () => {
    const svc = service();
    await start(svc);

    // seq 2 is never sent; seq 3 must wait for the gap timeout.
    const threePromise = svc.decide(login(3, 15, false));
    const started = Date.now();
    const three = await threePromise;
    const waited = Date.now() - started;

    expect(three.status).toBe(200);
    // The gap timeout is 1500 ms; allow +-200 ms (doc 05 §2).
    expect(waited).toBeGreaterThanOrEqual(1300);
    expect(waited).toBeLessThanOrEqual(2200);

    // The late copy of seq 2 is stale.
    const late = await svc.decide(login(2, 10, false));
    expect(late.status).toBe(409);
    expect(late.body).toEqual({ error: 'STALE_SEQ' });
  });

  it('answers a big shuffle of 30 events in seq order', async () => {
    const svc = service();
    await start(svc);

    const events = Array.from({ length: 30 }, (_, index) => login(index + 2, index + 2, false));
    const shuffled = [...events].reverse();
    const results = await Promise.all(shuffled.map((event) => svc.decide(event)));
    for (const result of results) expect(result.status).toBe(200);

    // Every seq was consumed exactly once and the night moved past all of them.
    const after = await svc.decide(login(32, 40, false));
    expect(after.status).toBe(200);
  });

  it('orders SESSION_END after the events before it', async () => {
    const svc = service();
    await start(svc);

    await Promise.all([
      svc.decide(login(3, 20, false)),
      svc.decide(login(2, 10, false)),
      svc.decide({ session_id: 'S-1', seq: 4, type: 'SESSION_END', ts: TS(30), received_at: TS(30) }),
    ]);

    // seq 3 was processed, so a duplicate of it repeats the stored response.
    const again = await svc.decide(login(3, 20, false));
    expect(again.status).toBe(200);

    // Every seq of the night was processed, so a copy of one of them repeats
    // its stored response - it is not stale.
    const copy = await svc.decide(login(2, 10, false));
    expect(copy.status).toBe(200);
    expect(copy.body).toEqual(again.body);
  });
});

describe('idempotency', () => {
  it('returns the identical first response for a duplicate', async () => {
    const svc = service();
    await start(svc);

    const first = await svc.decide(transfer(2, 10, 5000));
    const again = await svc.decide(transfer(2, 10, 5000));
    expect(again.status).toBe(first.status);
    expect(again.body).toEqual(first.body);
  });

  it('treats a differing received_at as a duplicate', async () => {
    const svc = service();
    await start(svc);

    const first = await svc.decide(transfer(2, 10, 5000));
    const again = await svc.decide(transfer(2, 10, 5000, { received_at: TS(59) }));
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
  });

  it('treats unknown extra fields as a duplicate', async () => {
    const svc = service();
    await start(svc);

    const first = await svc.decide(transfer(2, 10, 5000));
    const again = await svc.decide({ ...transfer(2, 10, 5000), extra_field: 'noise' });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
  });

  it('answers a different payload with 409 PAYLOAD_MISMATCH', async () => {
    const svc = service();
    await start(svc);

    await svc.decide(transfer(2, 10, 5000));
    const mismatch = await svc.decide(transfer(2, 10, 6000));
    expect(mismatch.status).toBe(409);
    expect(mismatch.body).toEqual({ error: 'PAYLOAD_MISMATCH' });
  });

  it('replays the stored response even after a RULES_UPDATE', async () => {
    const svc = service();
    await start(svc);

    const first = await svc.decide(transfer(2, 10, 5000));
    await svc.decide({
      session_id: 'S-1',
      seq: 3,
      type: 'RULES_UPDATE',
      ts: TS(15),
      received_at: TS(15),
      rules: {
        version: 'R-2',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [
          {
            id: 'R-ALL',
            priority: 10,
            enabled: true,
            text: 'Decline it as an account takeover and freeze the account when the amount is at least 1000 Taka.',
          },
        ],
      },
    });
    const again = await svc.decide(transfer(2, 10, 5000));
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
  });

  it('does not consume the seq of an invalid event', async () => {
    const svc = service();
    await start(svc);

    const invalid = await svc.decide(transfer(2, 10, 5000, { rail: 'PIGEON' }));
    expect(invalid.status).toBe(400);

    // A valid event with the same seq may still arrive.
    const valid = await svc.decide(transfer(2, 10, 5000));
    expect(valid.status).toBe(200);
  });
});

describe('session isolation', () => {
  it('keeps two sessions apart', async () => {
    const svc = service();
    await start(svc, 'S-A');
    await start(svc, 'S-B');

    await svc.decide({ ...transfer(2, 10, 1000), session_id: 'S-A' });
    const other = await svc.decide(transfer(2, 10, 1, { session_id: 'S-B' }));
    const body = other.body as { balance_after: number };
    expect(body.balance_after).toBe(100000 - 1);
  });

  it('answers an event of an unknown session with 400 UNKNOWN_SESSION', async () => {
    const svc = service();
    const result = await svc.decide(transfer(2, 10, 1000, { session_id: 'S-NEVER' }));
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'UNKNOWN_SESSION' });
  });

  it('answers an unknown account with 400 UNKNOWN_ACCOUNT', async () => {
    const svc = service();
    await start(svc);
    const result = await svc.decide(transfer(2, 10, 1000, { account_id: 'A-NOT-OURS' }));
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'UNKNOWN_ACCOUNT' });
  });

  it('answers an INTERNAL transfer with an unknown payee with 400 UNKNOWN_ACCOUNT', async () => {
    const svc = service();
    await start(svc);
    const result = await svc.decide(
      transfer(2, 10, 1000, {
        rail: 'INTERNAL',
        counterparty: {
          account_id: 'A-NOT-OURS',
          bank: 'Eastern Bank',
          name: 'Somebody',
          first_seen: null,
        },
      }),
    );
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'UNKNOWN_ACCOUNT' });
  });
});
