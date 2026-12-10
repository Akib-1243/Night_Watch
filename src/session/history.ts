/**
 * History store (doc 02 §6).
 *
 * Every valid, new, processed event of the night is appended, whatever decision
 * it got (including the step 2/3 declines). Features read this history.
 *
 * The current event is pushed AFTER its facts were computed - features that
 * count the current event do so virtually (doc 04).
 */

import type { NightEvent } from '../types.js';

export interface HistEvent {
  seq: number;
  type: string;
  /** Epoch seconds of the event's `ts`. */
  ts: number;
  event: NightEvent;
}

export class History {
  private readonly events: HistEvent[] = [];

  push(seq: number, type: string, ts: number, event: NightEvent): void {
    this.events.push({ seq, type, ts, event });
  }

  all(): HistEvent[] {
    return this.events;
  }

  get length(): number {
    return this.events.length;
  }

  /** History entries with the same value at `key` as `keyValue`. */
  byKey(key: string, keyValue: unknown): HistEvent[] {
    const out: HistEvent[] = [];
    for (const entry of this.events) {
      if (readKey(entry.event, key) === keyValue) out.push(entry);
    }
    return out;
  }
}

/**
 * Read a feature key from an event. The key names used by the registry are
 * dotted paths rooted at the event (`account_id`, `customer.id`, `device_id`,
 * `counterparty.account_id`, `card_id`).
 */
export function readKey(event: NightEvent, key: string): unknown {
  if (!key.includes('.')) {
    const value = (event as Record<string, unknown>)[key];
    return value === undefined ? undefined : value;
  }
  let current: unknown = event;
  for (const part of key.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
    if (current === undefined) return undefined;
  }
  return current;
}

/**
 * Read a field of an event (dotted path), returning undefined when absent.
 */
export function readField(event: NightEvent, field: string): unknown {
  if (!field.includes('.')) {
    const value = (event as Record<string, unknown>)[field];
    return value === undefined ? undefined : value;
  }
  let current: unknown = event;
  for (const part of field.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
    if (current === undefined) return undefined;
  }
  return current;
}
