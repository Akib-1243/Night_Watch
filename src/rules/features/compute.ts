/**
 * Generic feature computation (doc 04).
 *
 * One computer for every row of the registry - no per-feature code.
 */

import type { NightEvent } from '../../types.js';
import { History, readField, readKey } from '../../session/history.js';
import type { FeatureDef } from './registry.js';
import { inWindow, wholeMinutesBetween } from '../../util/time.js';

export interface FeatureContext {
  /** The current event. */
  event: NightEvent;
  /** Epoch seconds of the current event. */
  now: number;
  /** Processed history of the night (earlier events only). */
  history: History;
}

/**
 * A value is "missing" when it is absent or null. `undefined` is used
 * internally for missing; `null` is used for the JSON output.
 */
export const MISSING = undefined;

function matchesFilter(event: NightEvent, def: FeatureDef): boolean {
  if (!def.filter) return true;
  const value = readField(event, def.filter.field);
  switch (def.filter.op) {
    case 'eq':
      // `counterparty.first_seen` missing-or-null is one filter case
      // (f.out_new_sum_90m): absent or null both satisfy it.
      if (value === undefined || value === null) return def.filter.value === null;
      return value === def.filter.value;
    case 'gte':
      return typeof value === 'number' && value >= (def.filter.value as number);
    case 'lte':
      return typeof value === 'number' && value <= (def.filter.value as number);
    default:
      return false;
  }
}

/**
 * Compute one feature for the current event.
 *
 * Returns `undefined` when the feature is missing (the fact has no value).
 * A feature whose current event has no value at the key is missing (doc 04).
 */
export function computeFeature(def: FeatureDef, ctx: FeatureContext): unknown {
  const { event, now, history } = ctx;

  // The current event must have a value at the key, else the feature is missing.
  const currentKeyValue = readKey(event, def.key);
  if (currentKeyValue === undefined || currentKeyValue === null) return MISSING;

  const candidates: { ts: number; event: NightEvent }[] = [];

  for (const entry of history.all()) {
    if (!def.types.includes(entry.type as never)) continue;
    if (!matchesFilter(entry.event, def)) continue;
    const keyValue = readKey(entry.event, def.key);
    // A past event with no value at the key never counts.
    if (keyValue === undefined || keyValue === null) continue;
    if (keyValue !== currentKeyValue) continue;
    if (def.windowMin !== undefined && !inWindow(entry.ts, now, def.windowMin)) continue;
    candidates.push({ ts: entry.ts, event: entry.event });
  }

  if (def.includeCurrent) {
    if (def.types.includes(event.type as never) && matchesFilter(event, def)) {
      candidates.push({ ts: now, event });
    }
  }

  switch (def.kind) {
    case 'count':
      return candidates.length;

    case 'sum': {
      let total = 0;
      for (const candidate of candidates) {
        const value = readField(candidate.event, def.field!);
        if (typeof value !== 'number' || !Number.isFinite(value)) continue;
        total += value;
      }
      return total;
    }

    case 'max': {
      let max: number | undefined;
      for (const candidate of candidates) {
        const value = readField(candidate.event, def.field!);
        if (typeof value !== 'number' || !Number.isFinite(value)) continue;
        if (max === undefined || value > max) max = value;
      }
      return max === undefined ? MISSING : max;
    }

    case 'distinct': {
      const seen = new Set<string>();
      for (const candidate of candidates) {
        const value = readField(candidate.event, def.field!);
        if (value === undefined || value === null) continue;
        // Values of different types differ.
        seen.add(`${typeof value}:${String(value)}`);
      }
      return seen.size;
    }

    case 'last': {
      // The latest earlier event of those types with the same key. If that
      // event lacks the field, the value is missing - no fallback to an
      // older event (doc 04).
      if (candidates.length === 0) return MISSING;
      let latest = candidates[0];
      for (const candidate of candidates) {
        if (candidate.ts >= latest.ts) latest = candidate;
      }
      const value = readField(latest.event, def.field!);
      if (value === undefined || value === null) return MISSING;
      return value;
    }

    case 'minsSince': {
      if (candidates.length === 0) return MISSING;
      let latest = candidates[0];
      for (const candidate of candidates) {
        if (candidate.ts >= latest.ts) latest = candidate;
      }
      return wholeMinutesBetween(latest.ts, now);
    }

    default:
      return MISSING;
  }
}

/**
 * Compute a set of features for the current event.
 *
 * Only the features that an enabled rule of the live ruleset reads are
 * computed (doc 04), but the `facts` output must list every one of them.
 */
export function computeFeatures(
  keywords: Iterable<string>,
  ctx: FeatureContext,
): Record<string, unknown> {
  const facts: Record<string, unknown> = {};
  for (const keyword of keywords) {
    const def = FEATURE_LOOKUP.get(keyword);
    if (!def) {
      facts[keyword] = null;
      continue;
    }
    const value = computeFeature(def, ctx);
    facts[keyword] = value === undefined ? null : value;
  }
  return facts;
}

import { FEATURES } from './registry.js';
const FEATURE_LOOKUP = FEATURES;
