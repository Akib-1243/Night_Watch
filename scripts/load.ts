/**
 * Basic load/soak harness.
 *
 * Usage:
 *   npm run load -- http://127.0.0.1:8080
 */

const baseUrl = process.argv[2] ?? process.env.BASE_URL ?? 'http://127.0.0.1:8080';
const sessionCount = 50;
const eventsPerSession = 200;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function post(event: unknown): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${baseUrl}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = { __nonJson: text };
  }
  return { status: response.status, body };
}

async function runSession(sessionIndex: number): Promise<{ errors: number; latencies: number[] }> {
  const sessionId = `load-${Date.now().toString(36)}-${sessionIndex}`;
  const latencies: number[] = [];
  let errors = 0;

  const customer = {
    id: `C-${sessionIndex}`,
    segment: 'GENERAL',
    age_band: '26-35',
    account_age_days: 400,
    last_active_days: 1,
    avg_monthly_out: 50000,
    home_geo: 'Dhaka',
  };
  const base = {
    session_id: sessionId,
    ts: '2026-12-10T20:00:00+06:00',
    received_at: '2026-12-10T20:00:00+06:00',
  };

  const started = Date.now();
  let result = await post({
    ...base,
    seq: 1,
    type: 'SESSION_START',
    config: {
      night_start: base.ts,
      night_end: '2026-12-11T02:00:00+06:00',
      hold_capacity_per_hour: 20,
      gap_timeout_ms: 1500,
      accounts: [
        { account_id: `A-${sessionIndex}`, customer_id: customer.id, balance: eventsPerSession * 100 },
      ],
      rules: {
        version: 'LOAD',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [],
      },
    },
  });
  latencies.push(Date.now() - started);
  if (result.status >= 500) errors++;

  for (let seq = 2; seq < eventsPerSession; seq++) {
    const ts = `2026-12-10T20:${String(Math.floor(seq / 60)).padStart(2, '0')}:${String(seq % 60).padStart(2, '0')}+06:00`;
    const startedEvent = Date.now();
    result = await post({
      ...base,
      seq,
      ts,
      received_at: ts,
      type: 'BILL_PAY',
      customer,
      account_id: `A-${sessionIndex}`,
      amount: 100,
      biller_category: 'UTILITY',
    });
    latencies.push(Date.now() - startedEvent);
    if (result.status >= 500) errors++;
  }

  result = await post({ ...base, seq: eventsPerSession, type: 'SESSION_END', ts: '2026-12-11T02:00:00+06:00', received_at: '2026-12-11T02:00:00+06:00' });
  latencies.push(Date.now() - started);
  if (result.status >= 500) errors++;

  return { errors, latencies };
}

async function main(): Promise<void> {
  console.log(`Load test ${baseUrl}: ${sessionCount} sessions, ${eventsPerSession} events each`);
  const runs = await Promise.all(
    Array.from({ length: sessionCount }, (_unused, index) => runSession(index)),
  );
  const latencies = runs.flatMap((run) => run.latencies).sort((a, b) => a - b);
  const p99 = latencies[Math.floor(latencies.length * 0.99)] ?? 0;
  const errors = runs.reduce((sum, run) => sum + run.errors, 0);

  console.log(`requests: ${latencies.length}`);
  console.log(`p99_ms: ${p99}`);
  console.log(`5xx_errors: ${errors}`);
  if (errors > 0) process.exitCode = 1;

  await sleep(50);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
