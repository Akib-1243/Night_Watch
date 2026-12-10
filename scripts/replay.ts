/**
 * Replay harness (doc 05 §1).
 *
 *   npm run replay -- reference/Night_Watch_Night_0.json [baseUrl]
 *
 * Sends the deliveries of a night file in order and compares every graded
 * field to the expected status/body:
 *   error code, decision, reason_codes (ordered), matched_rules (ordered),
 *   actions, balance_after and each `facts` value (for the keys present in
 *   the expectation).
 *
 * Flags:
 *   --dup              re-send random events (must return identical bodies)
 *   --shuffle-wave     random order within waves
 *   --drop N           withhold seq N and send it >= 4 s later (expect 409
 *                      STALE_SEQ)
 *   --session <id>     override the session id (isolation checks)
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface Delivery {
  event: Record<string, unknown>;
  wave: string;
  block?: number;
  status: number;
  body: Record<string, unknown>;
}

interface NightFile {
  night: string;
  path: string;
  waves: { kind: string; order: number[] }[];
  deliveries: Delivery[];
}

interface GradedField {
  path: string;
  expected: unknown;
  actual: unknown;
}

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const positional = args.filter((a) => !a.startsWith('--'));

const nightPath = positional[0] ?? 'kit/reference/Night_Watch_Night_0.json';
const baseUrl = positional[1] ?? process.env.BASE_URL ?? 'http://127.0.0.1:8080';
const dropSeq = (() => {
  const index = args.indexOf('--drop');
  if (index === -1) return null;
  const value = args[index + 1];
  return value ? Number.parseInt(value, 10) : null;
})();
const sessionOverride = (() => {
  const index = args.indexOf('--session');
  if (index === -1) return null;
  return args[index + 1] ?? null;
})();

/**
 * The session id used for this run.
 *
 * A night is one session, and a session keeps its state for the whole run.
 * Replaying the same file twice against the same server would therefore hit
 * the previous run's state, so every run gets a fresh id unless one is given
 * explicitly with `--session`.
 */
const sessionId = sessionOverride ?? `replay-${Date.now().toString(36)}-${randomToken()}`;

function randomToken(): string {
  return Math.random().toString(36).slice(2, 8);
}

async function post(event: unknown): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${baseUrl}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  });
  let body: unknown = null;
  const text = await response.text();
  try {
    body = JSON.parse(text);
  } catch {
    body = { __nonJson: text };
  }
  return { status: response.status, body };
}

/** Compare every graded field of the expected body to the actual body. */
function compare(expected: Record<string, unknown>, actual: Record<string, unknown>): GradedField[] {
  const problems: GradedField[] = [];

  if (typeof expected['error'] === 'string') {
    if (actual['error'] !== expected['error']) {
      problems.push({ path: 'error', expected: expected['error'], actual: actual['error'] });
    }
    return problems;
  }

  if (expected['decision'] !== undefined) {
    if (actual['decision'] !== expected['decision']) {
      problems.push({ path: 'decision', expected: expected['decision'], actual: actual['decision'] });
    }
  }

  for (const field of ['reason_codes', 'matched_rules', 'actions']) {
    const expectedValue = expected[field];
    if (expectedValue === undefined) continue;
    const actualValue = actual[field];
    const expectedText = JSON.stringify(expectedValue);
    const actualText = JSON.stringify(actualValue);
    if (expectedText !== actualText) {
      problems.push({ path: field, expected: expectedValue, actual: actualValue });
    }
  }

  if (expected['balance_after'] !== undefined) {
    if (actual['balance_after'] !== expected['balance_after']) {
      problems.push({
        path: 'balance_after',
        expected: expected['balance_after'],
        actual: actual['balance_after'],
      });
    }
  }

  const expectedFacts = expected['facts'];
  if (expectedFacts && typeof expectedFacts === 'object') {
    const actualFacts = (actual['facts'] ?? {}) as Record<string, unknown>;
    for (const [key, value] of Object.entries(expectedFacts as Record<string, unknown>)) {
      if (!(key in actualFacts)) {
        problems.push({ path: `facts.${key}`, expected: value, actual: '<missing>' });
        continue;
      }
      if (actualFacts[key] !== value) {
        problems.push({ path: `facts.${key}`, expected: value, actual: actualFacts[key] });
      }
    }
  }

  return problems;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Deterministic pseudo-random so a replay run is reproducible. */
function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

async function main(): Promise<void> {
  const file = resolve(nightPath);
  const night = JSON.parse(readFileSync(file, 'utf8')) as NightFile;

  console.log(`Replay ${night.night} against ${baseUrl}`);
  console.log(`Deliveries: ${night.deliveries.length}, waves: ${JSON.stringify(night.waves)}`);

  const random = makeRandom(20261210);
  let failures = 0;
  let checked = 0;

  // The waves tell us which seqs are delivered concurrently.
  const waveOfSeq = new Map<number, number[]>();
  for (const wave of night.waves) {
    for (const seq of wave.order) waveOfSeq.set(seq, wave.order);
  }

  const deliveries = night.deliveries.map((delivery) => ({ ...delivery }));

  // --shuffle-wave: randomise the order inside each wave.
  if (flags.has('--shuffle-wave')) {
    for (const wave of night.waves) {
      const group = deliveries.filter((d) => wave.order.includes(d.event['seq'] as number));
      const shuffled = [...group].sort(() => random() - 0.5);
      const positions = deliveries.map((d, i) => ({ d, i })).filter(({ d }) => wave.order.includes(d.event['seq'] as number));
      for (const { i } of positions) deliveries[i] = shuffled.shift()!;
    }
  }

  // --drop N: withhold seq N and send it later.
  const dropped: { delivery: Delivery; index: number }[] = [];
  if (dropSeq !== null) {
    for (let i = deliveries.length - 1; i >= 0; i--) {
      if (deliveries[i].event['seq'] === dropSeq) {
        dropped.push({ delivery: deliveries[i], index: i });
        deliveries.splice(i, 1);
      }
    }
  }

  const results = new Map<number, { status: number; body: unknown }>();
  const expectedBySeq = new Map<number, Delivery>();
  for (const delivery of night.deliveries) {
    expectedBySeq.set(delivery.event['seq'] as number, delivery);
  }

  // With a seq withheld the night state differs from the recorded one, so the
  // recorded bodies no longer apply. Only the late copy is checked then (it
  // must be 409 STALE_SEQ).
  const gradedBodiesApply = dropped.length === 0;

  // Send the deliveries, wave by wave.
  const waveOrder = deliveries.map((d) => d.event['seq'] as number);
  const concurrentGroups = new Map<string, Delivery[]>();
  for (const delivery of deliveries) {
    const seq = delivery.event['seq'] as number;
    const group = waveOfSeq.get(seq);
    const key = group ? group.join(',') : `seq:${seq}`;
    if (!concurrentGroups.has(key)) concurrentGroups.set(key, []);
    concurrentGroups.get(key)!.push(delivery);
  }

  const processedGroups = new Set<string>();
  for (const delivery of deliveries) {
    const seq = delivery.event['seq'] as number;
    const group = waveOfSeq.get(seq);
    const key = group ? group.join(',') : `seq:${seq}`;

    if (processedGroups.has(key)) continue;
    processedGroups.add(key);

    const groupDeliveries = concurrentGroups.get(key)!;

    if (groupDeliveries.length === 1) {
      const only = groupDeliveries[0];
      const result = await send(only);
      results.set(seq, result);
      checked++;
      failures += report(
        seq,
        only,
        result,
        gradedBodiesApply ? expectedBySeq.get(seq) : undefined,
      );
    } else {
      // Fire the wave concurrently, in the file's order, with a small stagger.
      const promises = groupDeliveries.map(async (d, index) => {
        if (index > 0) await sleep(20);
        return { d, result: await send(d) };
      });
      const settled = await Promise.all(promises);
      for (const { d, result } of settled) {
        results.set(d.event['seq'] as number, result);
        checked++;
        failures += report(
          d.event['seq'] as number,
          d,
          result,
          gradedBodiesApply ? expectedBySeq.get(d.event['seq'] as number) : undefined,
        );
      }
    }
  }

  // --dup: re-send random events; the answer must be identical.
  if (flags.has('--dup')) {
    const candidates = night.deliveries.filter((d) => d.event['seq'] !== 1);
    const count = Math.max(1, Math.floor(candidates.length / 2));
    for (let i = 0; i < count; i++) {
      const delivery = candidates[Math.floor(random() * candidates.length)];
      const seq = delivery.event['seq'] as number;
      const first = results.get(seq);
      const again = await send(delivery);
      checked++;
      if (!first || !deepEqual(first.body, again.body) || first.status !== again.status) {
        failures++;
        console.log(
          `  DUP MISMATCH seq ${seq}: first=${JSON.stringify(first?.body)} again=${JSON.stringify(again.body)}`,
        );
      }
    }
  }

  // The dropped seq arrives after the gap timeout: expect 409 STALE_SEQ.
  for (const { delivery } of dropped) {
    await sleep(4200);
    const result = await send(delivery);
    checked++;
    const expected = { status: 409, body: { error: 'STALE_SEQ' } };
    if (result.status !== expected.status || !deepEqual(result.body, expected.body)) {
      failures++;
      console.log(
        `  STALE MISMATCH seq ${delivery.event['seq']}: expected 409 STALE_SEQ, got ${result.status} ${JSON.stringify(result.body)}`,
      );
    } else {
      console.log(`  ok  seq ${delivery.event['seq']} late copy -> 409 STALE_SEQ`);
    }
  }

  console.log('');
  console.log(failures === 0 ? `PASS: ${checked} deliveries checked, 0 mismatches` : `FAIL: ${failures} mismatches out of ${checked}`);
  process.exit(failures === 0 ? 0 : 1);
}

async function send(delivery: Delivery): Promise<{ status: number; body: unknown }> {
  const event = { ...delivery.event };
  // Every run uses its own session so a replay never inherits the state of
  // an earlier night on the same server.
  event['session_id'] = sessionId;
  return post(event);
}

function report(
  seq: number,
  delivery: Delivery,
  result: { status: number; body: unknown },
  expected?: Delivery,
): number {
  if (!expected) return 0;
  const problems = compare(expected.body, (result.body ?? {}) as Record<string, unknown>);
  if (result.status !== expected.status) {
    problems.unshift({ path: 'status', expected: expected.status, actual: result.status });
  }
  if (problems.length === 0) {
    console.log(`  ok  seq ${seq} ${delivery.event['type']} -> ${result.status}`);
  } else {
    console.log(`  FAIL seq ${seq} ${delivery.event['type']} -> ${result.status}`);
    for (const problem of problems) {
      console.log(
        `       ${problem.path}: expected ${JSON.stringify(problem.expected)} got ${JSON.stringify(problem.actual)}`,
      );
    }
  }
  return problems.length;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
