/**
 * Validation tests (doc 05 §2, "validation" row; doc 01 §6).
 *
 * Each error code and status must be produced, and an invalid event must
 * change no state and must not consume its seq.
 */

import { describe, expect, it } from 'vitest';
import { validateEvent } from '../src/validate.js';
import { rawEvent, sessionStart, transfer } from './helpers.js';

describe('validation', () => {
  it('accepts a well-formed SESSION_START', () => {
    const result = validateEvent(sessionStart());
    expect(result.ok).toBe(true);
  });

  it('accepts a well-formed TRANSFER', () => {
    const result = validateEvent(transfer(2, 10, 5000));
    expect(result.ok).toBe(true);
  });

  it('rejects a body that is not an object', () => {
    for (const body of [null, 'a string', 42, [1, 2]]) {
      const result = validateEvent(body);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe(400);
        expect(result.error).toBe('MALFORMED_JSON');
      }
    }
  });

  it('rejects an unknown event type', () => {
    const result = validateEvent(rawEvent({ type: 'NOT_A_TYPE' }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.error).toBe('UNKNOWN_TYPE');
    }
  });

  it('reports a missing required field as MISSING_FIELD', () => {
    const body = rawEvent({});
    delete body['session_id'];
    const result = validateEvent(body);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('MISSING_FIELD');
  });

  it('reports a null required field as MISSING_FIELD', () => {
    const result = validateEvent(transfer(2, 10, 1000, { account_id: null }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('MISSING_FIELD');
  });

  it('treats memo as optional', () => {
    const event = transfer(2, 10, 1000);
    delete (event as Record<string, unknown>)['memo'];
    const result = validateEvent(event);
    expect(result.ok).toBe(true);
  });

  it('accepts a null memo', () => {
    const result = validateEvent(transfer(2, 10, 1000, { memo: null }));
    expect(result.ok).toBe(true);
  });

  it('requires the counterparty.first_seen key but allows its null value', () => {
    const ok = validateEvent(
      transfer(2, 10, 1000, {
        counterparty: {
          account_id: 'X-1',
          bank: 'Eastern Bank',
          name: 'Somebody',
          first_seen: null,
        },
      }),
    );
    expect(ok.ok).toBe(true);

    const counterparty = {
      account_id: 'X-1',
      bank: 'Eastern Bank',
      name: 'Somebody',
    };
    const missing = validateEvent(transfer(2, 10, 1000, { counterparty }));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toBe('MISSING_FIELD');
  });

  it('rejects a non-integer or non-positive amount as INVALID_FIELD', () => {
    for (const amount of [0, -5, 12.5, '100']) {
      const result = validateEvent(transfer(2, 10, amount as number));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('INVALID_FIELD');
    }
  });

  it('rejects an unknown rail as INVALID_FIELD', () => {
    const result = validateEvent(transfer(2, 10, 1000, { rail: 'PIGEON' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('INVALID_FIELD');
  });

  it('rejects a malformed timestamp as INVALID_FIELD', () => {
    for (const ts of ['2026-12-10 23:00:00', '10/12/2026', '2026-13-10T23:00:00+06:00']) {
      const result = validateEvent(rawEvent({ ts, received_at: ts }));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('INVALID_FIELD');
    }
  });

  it('rejects a non-boolean success flag as INVALID_FIELD', () => {
    const result = validateEvent(rawEvent({ success: 'yes' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('INVALID_FIELD');
  });

  it('rejects a non-integer seq as INVALID_FIELD', () => {
    const result = validateEvent(rawEvent({ seq: 1.5 }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('INVALID_FIELD');
  });

  it('rejects an unknown customer segment as INVALID_FIELD', () => {
    const result = validateEvent(
      rawEvent({
        customer: {
          id: 'C-1',
          segment: 'ROCKET',
          age_band: '26-35',
          account_age_days: 10,
          last_active_days: 1,
          avg_monthly_out: 0,
          home_geo: 'Rajshahi',
        },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('INVALID_FIELD');
  });

  it('rejects an unknown verdict as INVALID_FIELD', () => {
    const result = validateEvent(rawEvent({ type: 'ANALYST_VERDICT', ref_seq: 3, verdict: 'MAYBE' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('INVALID_FIELD');
  });

  it('ignores unknown extra fields', () => {
    const result = validateEvent(rawEvent({ something_new: 'ignored' }));
    expect(result.ok).toBe(true);
  });
});
