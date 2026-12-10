# 02 — Architecture

## 1. Shape
One Node process, in-memory state, per-session "actor". No DB required (optional append-only log for crash recovery is a stretch goal).

```
HTTP (Fastify)
  └─ POST /decide
       1. parse + validate  (validate.ts)  ── 400s
       2. registry.get(session)             ── UNKNOWN_SESSION
       3. session.submit(event) → Promise<{status, body}>
              ├─ dup / mismatch / stale check   (idempotency table: seq → {payloadHash, promise|response})
              ├─ reorder buffer + gap timer     (reorder.ts)
              └─ serial processor loop          (processNext) ── pipeline/decide.ts
                    ├─ ledger.ts       balances, holds, freezes, hold capacity
                    ├─ history.ts      processed events + indexes
                    ├─ rules/engine.ts evaluate compiled ruleset
                    ├─ rules/features  registry-driven feature computation
                    └─ pipeline/verdict.ts
```

## 2. Suggested layout
```
src/
  server.ts            routes, 8 s guard, global error handler (always JSON)
  validate.ts          per-type schema → {ok,event} | {status,error}
  config/assumptions.ts  switches A1..A5 (AGENT.md)
  session/
    registry.ts        Map<id, Session>, TTL eviction (≥6 h after last activity)
    session.ts         Session: state + submit() + loop
    reorder.ts         buffer, nextSeq, givenUp set, gap timer
    ledger.ts          available balance, holds Map<seq,Hold>, frozen Set, hourCapacity Map<hourKey,count>, fraudPayees Set
    history.ts         HistEvent[] + index by account/customer/card/device/counterparty
  pipeline/
    decide.ts          steps 1–7
    verdict.ts         ANALYST_VERDICT logic
    respond.ts         builds response bodies (+explanation)
  rules/
    types.ts           Condition, Rule, Ruleset, Compiled
    engine.ts          sort, evaluate, aggregate (A1), freeze detection, facts collection
    facts.ts           event.* resolver + built-in facts
    features/registry.ts   declarative defs (doc 04)
    features/compute.ts    generic count/sum/max/distinct/last/minsSince
    compiler/…         see doc 03
  util/time.ts         parse ts, Dhaka hour/date, whole-minutes diff
  util/canon.ts        canonical JSON + hash
tests/  scripts/replay.ts  scripts/gen-rule-texts.ts
```

## 3. Session state
```ts
Session {
  id, config, startedAt,
  nextSeq: number,                        // next seq to process
  buffer: Map<seq, Pending>,              // arrived, waiting for turn
  givenUp: Set<seq>,                      // slots abandoned
  processed: Map<seq, {hash, response, status}>,   // idempotency store
  ledger, history,
  ruleset: {compiled: Compiled|null, default:{decision,reason}, version},
  fraudPayees: Set<string>,
}
Pending { event, hash, resolve(response), arrivedAt }
```

## 4. Request lifecycle inside `submit`
1. `processed.has(seq)` → same hash ? return stored (or await its in-flight promise) : 409 PAYLOAD_MISMATCH.
2. `givenUp.has(seq)` or `seq < nextSeq` → 409 STALE_SEQ.
3. `buffer.has(seq)` (in flight) → hash same ? share its promise : 409 PAYLOAD_MISMATCH.
4. Else put into `buffer`, kick `drain()`; return a promise resolved when processed.
5. `drain()`: `while buffer.has(nextSeq) { process synchronously; nextSeq++ }`. If the buffer is non-empty but `nextSeq` is missing → start/keep the gap timer (A3). On expiry: add all missing seqs `< min(buffer keys)` to `givenUp`, set `nextSeq = min(buffer keys)`, drain again.
6. SESSION_START creates the session synchronously (registry), compiles rules (async allowed here), processes seq 1.

**Compile ahead:** when a `RULES_UPDATE`/`SESSION_START` event arrives (even out of order), start compiling immediately (promise cached by ruleset hash). When its turn comes, `await` that promise — this is the only `await` allowed inside the loop, and it happens *before* any state mutation for that event. Make the loop `async` but have every money event processed in a synchronous block.

**Single-flight loop:** guard with a `draining` flag so two `drain()` calls never interleave.

## 5. Concurrency & money safety
- All state mutations for an event happen in one synchronous function `applyEvent(event)`: funds check → rules → capacity → freeze → debit/hold → store → history push. No `await` inside.
- Because events of a session are consumed strictly in `seq` order by one loop, 30 simultaneous withdrawals on one account are simply 30 sequential decisions; the (n+1)th sees the reduced balance.
- Different sessions run independently (separate objects); heavy work (LLM compile) is async and never blocks the event loop.

## 6. History model
Append `{seq, type, ts(epoch s), event}` for every valid, new, **processed** event (all types, every decision, including steps 2–3 declines). Not stored: invalid, duplicates, given-up, never processed. Push the current event **after** computing its facts (features count "earlier" events; "current also counts" features add the current event virtually — see doc 04).
Indexes (Map<key, HistEvent[]> in ts order): by `account_id`, `customer.id`, `card_id`, `device_id`, `counterparty.account_id`. Per-event feature cost is then O(events for that key in the window); nights are small, so even a linear scan is fine — prefer correctness.

## 7. Time utilities
- Parse `ts` to epoch seconds (offset is +06:00). Dhaka hour = `floor(((epoch + 21600) % 86400)/3600)`; hour bucket key = `floor((epoch+21600)/3600)`.
- Whole minutes = `floor((t − t0)/60)`. Window membership `t−W*60 ≤ ts ≤ t`.
- `first_seen_days` = Dhaka calendar-date difference between the event's date and `first_seen` (YYYY-MM-DD).
- Use plain JS numbers (safe to 2^53); never bitwise ops on amounts.

## 8. Performance & hosting
- Target p99 < 200 ms per event excluding compile; compile < 5 s with timeout + fallback.
- Always-on instance (Render paid tier, Railway, Fly.io `min_machines_running=1`, or a VPS + nginx/Caddy). Avoid free tiers that sleep or restart: state is in memory.
- Memory: evict sessions idle > 6 h; keep processed responses (duplicates may arrive late).
- Logging: one structured line per request (session, seq, type, status, ms). No PII concerns (synthetic).
