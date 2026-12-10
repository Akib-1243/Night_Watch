/**
 * Session registry (doc 02 §3).
 *
 * One map of `session_id` -> Session. Sessions are fully isolated: no state
 * leaks between nights. Sessions idle for more than 6 h are evicted.
 */

import { Session } from './session.js';
import { assumptions } from '../config/assumptions.js';

export class SessionRegistry {
  private readonly sessions = new Map<string, Session>();
  private lastSweep = 0;

  get(sessionId: string): Session | undefined {
    return this.sessions.get(sessionId);
  }

  /**
   * Get the session, creating it when needed.
   *
   * A session is created when a SESSION_START arrives; the registry only
   * hands out an existing session for other events (so a non-SESSION_START
   * event for an unknown night gets UNKNOWN_SESSION).
   */
  ensure(sessionId: string, gapTimeoutMs?: number): Session {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      existing.lastActivityAt = Date.now();
      return existing;
    }
    const session = new Session(sessionId, gapTimeoutMs);
    this.sessions.set(sessionId, session);
    this.sweepIfDue();
    return session;
  }

  get size(): number {
    return this.sessions.size;
  }

  /** Evict sessions that have been idle for too long. */
  sweepIfDue(): void {
    const now = Date.now();
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [id, session] of this.sessions) {
      if (now - session.lastActivityAt > assumptions.sessionTtlMs) {
        session.dispose();
        this.sessions.delete(id);
      }
    }
  }

  disposeAll(): void {
    for (const session of this.sessions.values()) session.dispose();
    this.sessions.clear();
  }
}
