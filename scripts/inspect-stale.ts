/**
 * Diagnostic: replay one night but withhold a seq and report what the
 * server answered for the late copy.
 *
 *   npx tsx scripts/inspect-stale.ts kit/reference/Night_Watch_Night_0.json 3 http://127.0.0.1:8080
 */

import fs from 'node:fs';

const [file, seqArg = '3', baseUrl = 'http://127.0.0.1:8080', sessionOverride] = process.argv.slice(2);
const night = JSON.parse(fs.readFileSync(file, 'utf8')) as {
  deliveries: { event: Record<string, unknown> }[];
};
const dropSeq = Number(seqArg);
const sessionId = sessionOverride ?? String(night.deliveries[0].event['session_id']);

async function send(event: unknown) {
  const payload = { ...(event as Record<string, unknown>), session_id: sessionId };
  const response = await fetch(`${baseUrl}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep the raw text */
  }
  return { status: response.status, body };
}

const kept = night.deliveries.filter((d) => d.event['seq'] !== dropSeq);
const dropped = night.deliveries.find((d) => d.event['seq'] === dropSeq)!;

for (const delivery of kept) {
  const result = await send(delivery.event);
  console.log(`seq ${delivery.event['seq']} -> ${result.status}`);
}

console.log('waiting for the gap timeout...');
await new Promise((resolve) => setTimeout(resolve, 4200));

const late = await send(dropped.event);
console.log(`late seq ${dropSeq} -> ${late.status} ${JSON.stringify(late.body)}`);
console.log(`expected: 409 {"error":"STALE_SEQ"}`);
console.log(`session ${sessionId}`);
