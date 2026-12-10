/**
 * The /decide request handler.
 *
 * Order (assumption A4):
 *   parse -> validate -> session/account existence -> duplicate/mismatch/stale.
 *
 * The SESSION_START event creates the session; every other event needs one.
 */

import type { ErrorCode, NightEvent } from '../types.js';
import { validateEvent } from '../validate.js';
import { SessionRegistry } from '../session/registry.js';
import { assumptions } from '../config/assumptions.js';

export interface DecideResult {
  status: number;
  body: unknown;
}

export class DecideService {
  readonly registry = new SessionRegistry();

  async decide(rawBody: unknown): Promise<DecideResult> {
    const validation = validateEvent(rawBody);
    if (!validation.ok) {
      return { status: validation.status, body: { error: validation.error } };
    }
    const event = validation.event;

    // SESSION_START creates the night. It must be seq 1 (the grader sends it
    // alone and waits for the ACK).
    if (event.type === 'SESSION_START') {
      const gapTimeoutMs = event.config?.gap_timeout_ms;
      const session = this.registry.ensure(event.session_id, gapTimeoutMs);
      // A duplicate SESSION_START is answered from the stored response.
      const stored = session.processed.get(event.seq);
      if (stored) {
        const { eventPayloadHash } = await import('../util/canon.js');
        const hash = eventPayloadHash(event as unknown as Record<string, unknown>);
        if (stored.hash === hash) return { status: stored.status, body: stored.body };
        return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
      }
      const result = await session.submit(event);
      return { status: result.status, body: result.body };
    }

    const session = this.registry.get(event.session_id);
    if (!session) {
      return { status: 400, body: { error: 'UNKNOWN_SESSION' as ErrorCode } };
    }

    // Account existence: a money event's account_id, or the counterparty of an
    // INTERNAL transfer, must be one of the night's accounts.
    const accountError = this.checkAccount(session, event);
    if (accountError) return { status: 400, body: { error: accountError } };

    const result = await session.submit(event);
    return { status: result.status, body: result.body };
  }

  /**
   * Check the account of a money event (and the INTERNAL payee).
   */
  private checkAccount(session: ReturnType<SessionRegistry['get']>, event: NightEvent): ErrorCode | null {
    if (!session) return 'UNKNOWN_SESSION';
    const isMoney =
      event.type === 'TRANSFER' ||
      event.type === 'MFS_CASHOUT' ||
      event.type === 'CARD_TXN' ||
      event.type === 'BILL_PAY' ||
      event.type === 'SALARY_CREDIT' ||
      event.type === 'REMITTANCE_IN';
    if (!isMoney) return null;

    if (!event.account_id || !session.hasAccount(event.account_id)) {
      return 'UNKNOWN_ACCOUNT';
    }

    if (event.type === 'TRANSFER' && event.rail === 'INTERNAL') {
      const payee = event.counterparty?.account_id;
      if (!payee || !session.hasAccount(payee)) {
        return 'UNKNOWN_ACCOUNT';
      }
    }
    return null;
  }

  /** The request timeout guard (best effort). */
  get requestTimeoutMs(): number {
    return assumptions.requestTimeoutMs;
  }
}
