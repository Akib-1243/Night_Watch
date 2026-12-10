/**
 * Reorder buffer (doc 02 §4, assumption A3).
 *
 * Events may arrive out of order. The buffer holds events until their seq
 * arrives; when the gap timeout expires the missing seqs below the lowest
 * buffered seq are given up (never waited for again - a late copy gets
 * 409 STALE_SEQ).
 */

import type { NightEvent } from '../types.js';

export interface Pending {
  event: NightEvent;
  hash: string;
  tsEpoch: number;
  arrivedAt: number;
  resolve: (result: { status: number; body: unknown }) => void;
  reject: (error: Error) => void;
}

export class ReorderBuffer {
  /** Next seq to process. */
  nextSeq = 1;
  /** Buffered events waiting for their turn. */
  readonly buffer = new Map<number, Pending>();
  /** Seqs that were given up (a late copy is stale). */
  readonly givenUp = new Set<number>();
  private gapTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly gapTimeoutMs: number,
    private readonly onGapExpiry: (missingBelow: number) => void,
  ) {}

  /** The lowest buffered seq, or null when nothing is buffered. */
  lowestBuffered(): number | null {
    if (this.buffer.size === 0) return null;
    let lowest = Infinity;
    for (const seq of this.buffer.keys()) if (seq < lowest) lowest = seq;
    return lowest;
  }

  /**
   * Start or keep the gap timer. It fires when the lowest buffered seq has
   * been waiting for `gapTimeoutMs`.
   */
  armGapTimer(): void {
    if (this.gapTimer) return;
    const lowest = this.lowestBuffered();
    if (lowest === null) return;
    this.gapTimer = setTimeout(() => {
      this.gapTimer = null;
      const currentLowest = this.lowestBuffered();
      if (currentLowest === null) return;
      if (currentLowest <= this.nextSeq) {
        // The missing seq arrived in the meantime; nothing to give up.
        return;
      }
      // Give up every seq below the lowest buffered seq.
      for (let seq = this.nextSeq; seq < currentLowest; seq++) {
        this.givenUp.add(seq);
      }
      this.nextSeq = currentLowest;
      this.onGapExpiry(currentLowest);
    }, this.gapTimeoutMs);
    if (typeof this.gapTimer.unref === 'function') this.gapTimer.unref();
  }

  clearGapTimer(): void {
    if (this.gapTimer) {
      clearTimeout(this.gapTimer);
      this.gapTimer = null;
    }
  }

  /**
   * True when the seq has been given up or the night already moved past it.
   */
  isStale(seq: number): boolean {
    return this.givenUp.has(seq) || seq < this.nextSeq;
  }

  dispose(): void {
    this.clearGapTimer();
  }
}
