/**
 * Diagnostic: post one delivery of a night file to a running server and
 * print the response body.
 *
 *   npx tsx scripts/inspect-response.ts kit/reference/Night_Watch_Night_0.json 6 http://127.0.0.1:8080
 */

import fs from 'node:fs';

const [file, seqArg, baseUrl = 'http://127.0.0.1:8080'] = process.argv.slice(2);
if (!file) {
  console.error('usage: inspect-response <night.json> [seq] [baseUrl]');
  process.exit(1);
}

const night = JSON.parse(fs.readFileSync(file, 'utf8')) as {
  deliveries: { event: { seq: number } }[];
};
const seq = seqArg ? Number(seqArg) : undefined;
const delivery = night.deliveries.find((d) => d.event.seq === seq) ?? night.deliveries[0];

const response = await fetch(`${baseUrl}/decide`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(delivery.event),
});
const body = await response.text();
console.log('status', response.status);
try {
  console.log(JSON.stringify(JSON.parse(body), null, 2));
} catch {
  console.log(body);
}
