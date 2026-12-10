/**
 * Session: one night (doc 02 §3, §4).
 *
 * A session owns the night state and processes its events strictly in `seq`
 * order, one at a time. All money mutations happen synchronously inside
 * `applyEvent`, so 30 parallel withdrawals on one account are simply 30
 * sequential decisions - no double-spend.
 */

import type {
  CompiledRuleset,
  DecisionResponse,
  ErrorCode,
  NightEvent,
} from '../types.js';
import { isMoneyEvent, isMoneyOut } from '../types.js';
import { assumptions } from '../config/assumptions.js';
import { eventPayloadHash } from '../util/canon.js';
import { Ledger } from './ledger.js';
import { History } from './history.js';
import { ReorderBuffer, type Pending } from './reorder.js';
import { ackResponse, decideMoneyEvent } from '../pipeline/decide.js';
import { applyVerdict } from '../pipeline/verdict.js';
import { compileRuleset, type CompilePromise } from '../rules/compiler/index.js';

export interface SubmitResult {
  status: number;
  body: DecisionResponse | { error: ErrorCode };
}

interface StoredResponse {
  hash: string;
  status: number;
  body: DecisionResponse | { error: ErrorCode };
}

export class Session {
  readonly id: string;
  readonly createdAt: number;
  lastActivityAt: number;

  config: NightEvent['config'] | null = null;
  ledger: Ledger | null = null;
  readonly history = new History();
  /** Stored response per processed seq (idempotency). */
  readonly processed = new Map<number, StoredResponse>();
  /** The event per processed seq (needed by analyst verdicts). */
  readonly processedEvents = new Map<number, NightEvent>();
  /** Payee account ids confirmed as fraudsters. */
  readonly fraudPayees = new Set<string>();
  /** (customerId|beneficiaryAccountId) -> ts of the latest BENEFICIARY_ADD. */
  readonly beneficiaryAdds = new Map<string, number>();

  ruleset: CompiledRuleset | null = null;
  rulesetVersion: string | null = null;

  private readonly reorder: ReorderBuffer;
  private draining = false;
  private drainPromise: Promise<void> | null = null;
  /** Compile-ahead promises, keyed by the ruleset hash. */
  private readonly compileCache = new Map<string, CompilePromise>();

  constructor(id: string, gapTimeoutMs?: number) {
    this.id = id;
    this.createdAt = Date.now();
    this.lastActivityAt = Date.now();
    this.reorder = new ReorderBuffer(
      gapTimeoutMs && gapTimeoutMs > 0 ? gapTimeoutMs : assumptions.defaultGapTimeoutMs,
      () => {
        // The gap expired: unblock the buffered events.
        void this.drain();
      },
    );
  }

  get holdCapacityPerHour(): number {
    return this.config?.hold_capacity_per_hour ?? 0;
  }

  /**
   * Submit an event. Returns the HTTP status and body.
   */
  async submit(event: NightEvent): Promise<SubmitResult> {
    this.lastActivityAt = Date.now();
    const hash = eventPayloadHash(event as unknown as Record<string, unknown>);

    // 1. Duplicate / mismatch check against a stored response.
    const stored = this.processed.get(event.seq);
    if (stored) {
      if (stored.hash === hash) return { status: stored.status, body: stored.body };
      return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
    }

    // 2. Stale check: the night already moved past this seq.
    if (this.reorder.isStale(event.seq)) {
      return { status: 409, body: { error: 'STALE_SEQ' } };
    }

    // 3. Already buffered (in flight) - share the promise or report a mismatch.
    const buffered = this.reorder.buffer.get(event.seq);
    if (buffered) {
      if (buffered.hash === hash) {
        return await new Promise<SubmitResult>((resolve) => {
          const original = buffered.resolve;
          buffered.resolve = (result) => {
            original(result);
            resolve({ status: result.status, body: result.body as SubmitResult['body'] });
          };
        });
      }
      return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
    }

    // 4. Buffer it and start the drain.
    const promise = new Promise<SubmitResult>((resolve, reject) => {
      const pending: Pending = {
        event,
        hash,
        tsEpoch: 0,
        arrivedAt: Date.now(),
        resolve: (result) => resolve({ status: result.status, body: result.body as SubmitResult['body'] }),
        reject,
      };
      this.reorder.buffer.set(event.seq, pending);
    });

    // Pre-compile as soon as the event arrives (doc 02 §4, doc 03 §5).
    this.precompile(event);

    this.reorder.armGapTimer();
    void this.drain();

    return promise;
  }

  /**
   * Start compiling the ruleset of a SESSION_START / RULES_UPDATE event as
   * soon as it arrives, even out of order.
   */
  private precompile(event: NightEvent): void {
    const rulesetInput =
      event.type === 'SESSION_START' ? event.config?.rules : event.type === 'RULES_UPDATE' ? event.rules : undefined;
    if (!rulesetInput) return;
    void this.ensureCompiled(rulesetInput);
  }

  /**
   * Compile (or reuse) a ruleset. The promise is cached by ruleset hash so
   * the compile-ahead work is shared.
   */
  private ensureCompiled(rulesetInput: NonNullable<NightEvent['rules']>): CompilePromise {
    const key = JSON.stringify(rulesetInput);
    const cached = this.compileCache.get(key);
    if (cached) return cached;
    const promise = compileRuleset(rulesetInput);
    this.compileCache.set(key, promise);
    return promise;
  }

  /**
   * The serial processing loop. Only one drain runs at a time.
   */
  private async drain(): Promise<void> {
    if (this.draining) {
      // Another drain is running; wait for it to finish, then run again if
      // there is still work.
      if (this.drainPromise) await this.drainPromise;
      if (this.reorder.buffer.size > 0 && !this.draining) {
        this.draining = true;
        this.drainPromise = this.drainLoop();
        try {
          await this.drainPromise;
        } finally {
          this.draining = false;
          this.drainPromise = null;
        }
      }
      return;
    }

    this.draining = true;
    this.drainPromise = this.drainLoop();
    try {
      await this.drainPromise;
    } finally {
      this.draining = false;
      this.drainPromise = null;
    }
  }

  /**
   * Process buffered events in seq order.
   *
   * The only `await` inside the loop is the ruleset compilation, and it
   * happens BEFORE any state mutation of that event (doc 02 §4).
   */
  private async drainLoop(): Promise<void> {
    for (;;) {
      const pending = this.reorder.buffer.get(this.reorder.nextSeq);
      if (!pending) {
        // Nothing to process: wait for the gap timer if anything is buffered.
        if (this.reorder.buffer.size > 0) this.reorder.armGapTimer();
        return;
      }
      this.reorder.buffer.delete(this.reorder.nextSeq);
      this.reorder.clearGapTimer();

      try {
        const result = await this.processEvent(pending);
        pending.resolve(result);
      } catch (error) {
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      } finally {
        this.reorder.nextSeq = pending.event.seq + 1;
        this.reorder.markProcessed(pending.event.seq);
      }
    }
  }

  /**
   * Process one event. Returns the response.
   */
  private async processEvent(pending: Pending): Promise<{ status: number; body: unknown }> {
    const event = pending.event;

    // SESSION_START creates the night. It must be seq 1.
    if (event.type === 'SESSION_START') {
      this.config = event.config ?? null;
      this.ledger = new Ledger(event.config?.accounts ?? []);
      const compiled = await this.ensureCompiled(event.config!.rules);
      this.ruleset = compiled.ruleset;
      this.rulesetVersion = compiled.ruleset.version;
      const body = ackResponse();
      this.store(pending, 200, body);
      this.pushHistory(event);
      return { status: 200, body };
    }

    // A RULES_UPDATE replaces the ruleset for the events that follow it.
    if (event.type === 'RULES_UPDATE') {
      const compiled = await this.ensureCompiled(event.rules!);
      this.ruleset = compiled.ruleset;
      this.rulesetVersion = compiled.ruleset.version;
      const body = ackResponse();
      this.store(pending, 200, body);
      this.pushHistory(event);
      return { status: 200, body };
    }

    // Every other event needs the night to exist.
    if (!this.config || !this.ledger || !this.ruleset) {
      // The session exists in the registry but has no SESSION_START yet; the
      // caller answers UNKNOWN_SESSION before reaching here.
      const body = { error: 'UNKNOWN_SESSION' as ErrorCode };
      this.store(pending, 400, body);
      return { status: 400, body };
    }

    // ANALYST_VERDICT: apply the money effect, then answer with the ACK.
    if (event.type === 'ANALYST_VERDICT') {
      const stored = this.processed.get(event.ref_seq!);
      const referencedEvent = this.processedEvents.get(event.ref_seq!);
      applyVerdict(event, {
        ledger: this.ledger,
        stored: stored
          ? { decision: (stored.body as DecisionResponse).decision ?? 'ACK', holdSeq: null }
          : undefined,
        referencedEvent,
      });
      const body = ackResponse();
      this.store(pending, 200, body);
      this.pushHistory(event);
      return { status: 200, body };
    }

    if (!isMoneyEvent(event.type)) {
      // Any other non-money event (LOGIN, SIM_SWAP, ...).
      const body = ackResponse();
      this.store(pending, 200, body);
      this.pushHistory(event);
      return { status: 200, body };
    }

    // Money event: the whole pipeline, synchronously.
    const outcome = decideMoneyEvent({
      event,
      now: this.tsEpochOf(event),
      ledger: this.ledger,
      history: this.history,
      ruleset: this.ruleset,
      holdCapacityPerHour: this.holdCapacityPerHour,
      fraudPayees: this.fraudPayees,
      beneficiaryAdds: this.beneficiaryAdds,
    });

    if (outcome.holdSeq !== null) {
      const target = this.ledger.internalCreditTarget(event);
      this.ledger.holds.set(outcome.holdSeq, {
        seq: outcome.holdSeq,
        accountId: event.account_id!,
        amount: event.amount!,
        creditAccountId: target,
        ts: this.tsEpochOf(event),
        resolved: false,
      });
    }

    this.store(pending, 200, outcome.response);
    this.pushHistory(event);
    return { status: 200, body: outcome.response };
  }

  private tsEpochOf(event: NightEvent): number {
    const epoch = Date.parse(event.ts);
    return Number.isFinite(epoch) ? Math.floor(epoch / 1000) : 0;
  }

  /**
   * Store the response under its seq and remember the event.
   */
  private store(
    pending: Pending,
    status: number,
    body: DecisionResponse | { error: ErrorCode },
  ): void {
    this.processed.set(pending.event.seq, { hash: pending.hash, status, body });
    this.processedEvents.set(pending.event.seq, pending.event);
  }

  /**
   * Append the event to the history (after its facts were computed).
   */
  private pushHistory(event: NightEvent): void {
    if (event.type === 'BENEFICIARY_ADD') {
      const customerId = event.customer?.id;
      const beneficiaryAccount = event.beneficiary?.account_id;
      if (customerId !== undefined && beneficiaryAccount !== undefined) {
        const key = `${customerId}|${beneficiaryAccount}`;
        const previous = this.beneficiaryAdds.get(key);
        const ts = this.tsEpochOf(event);
        if (previous === undefined || ts >= previous) this.beneficiaryAdds.set(key, ts);
      }
    }
    this.history.push(event.seq, event.type, this.tsEpochOf(event), event);
  }

  /** Accounts known to this night. */
  hasAccount(accountId: string): boolean {
    return this.ledger ? this.ledger.balances.has(accountId) : false;
  }

  dispose(): void {
    this.reorder.dispose();
  }
}
