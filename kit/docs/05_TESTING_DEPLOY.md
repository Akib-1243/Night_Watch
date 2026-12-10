# 05 — Testing, deploy, submission

## 1. Replay harness (build first, use always)
`scripts/replay.ts <night.json> <baseUrl>`:
- Sends deliveries in file order. `wave:"seq"` = sequential; `wave:"ooo"` with `order:[4,3]` = fire those seqs concurrently in that order (≤100 ms stagger).
- Compares **every** graded field to `status`/`body`: error code, decision, reason_codes (ordered), matched_rules (ordered), actions, balance_after, and each `facts` value (for keys present in expected). Print a diff per mismatch.
- Flags: `--dup` re-sends random events (must return identical bodies), `--shuffle-wave` random order within waves, `--drop N` withholds seq N and later sends it ≥4 s after the gap timeout (expect 409 STALE_SEQ).
- Night 0 (`reference/Night_Watch_Night_0.json`) must pass 100%. Expected there: seq 6 = HOLD, `ACCOUNT_TAKEOVER`, matched `R-ATO-03`, `balance_after` 65000, facts `{f.mins_since_sim_swap:15, counterparty.is_new:true, f.out_count_10m:0, f.failed_logins_45m:2}` (note: R-ATO-02 reads `f.mins_since_sim_swap`, `counterparty.is_new`, `f.out_count_10m` and R-ATO-03 reads `f.failed_logins_45m`; `event.amount` is not echoed).

## 2. Test matrix (vitest)
| area | must prove |
|---|---|
| validation | each error code/status; null ⇒ MISSING_FIELD; `memo` optional; `first_seen:null` ok but absent ⇒ MISSING; bad ts/amount/rail ⇒ INVALID_FIELD; INTERNAL unknown payee ⇒ UNKNOWN_ACCOUNT; invalid event does not consume seq |
| reorder | arrival `[4,3]`, `[5,3,4]`, big shuffles of 30; lost seq ⇒ unblocked after `gap_timeout_ms` (±200 ms); late copy ⇒ 409 STALE_SEQ; SESSION_END ordering |
| idempotency | duplicate before/after processing returns the identical first response even after RULES_UPDATE; different payload ⇒ 409; `received_at` difference alone ⇒ duplicate |
| ledger | credit, approve, hold reservation, DECLINE no-op; FRAUD releases, LEGIT captures (+INTERNAL credit); verdict on non-HOLD/unknown/future seq = no effect; repeated verdict no-op; frozen blocks later money-out but not credits; INTERNAL approve credits receiver at once |
| capacity | per Dhaka hour bucket; converted-to-APPROVE holds do not consume; never refunded after verdict; hour boundary |
| concurrency | 30 parallel withdrawals on one account with balance for k of them ⇒ exactly k approved; many sessions in parallel stay isolated |
| features | doc 04 unit tests |
| engine | priority/id ordering, stop semantics, non-matching stop, disabled rules skipped, missing-fact leaves (`neq`/`not_in` false, `not` flips), contains_any NFC/lowercase/empty element, type strictness (true vs 1, "7000" vs 7000), A1 aggregation, freeze detection, default when no match, `facts` includes facts of rules skipped by stop |
| compiler | doc 03 §8 fixtures + generated round-trip ≥99% |
| pipeline order | frozen before funds; funds before rules; capacity after rules; freeze after capacity |

## 3. Load / soak
`scripts/load.ts`: 50 concurrent sessions × 200 events, bursts of 30 on one account, random reorder/dups. Assert: zero 5xx, p99 < 500 ms (excl. compile), balances never negative, memory flat. Run it **against the deployed URL**.

## 4. Deploy
- Dockerfile: `node:20-slim`, `npm ci --omit=dev`, `node dist/server.js`, `PORT` from env, listen `0.0.0.0`.
- Host: always-on single instance with HTTPS (Render paid / Railway / Fly.io with `min_machines_running=1`, or VPS + Caddy). One replica only.
- Env: `ANTHROPIC_API_KEY`, `COMPILER_MODEL`, `PORT`. Outbound internet must be allowed.
- Set `server.keepAliveTimeout` > 65 s; request timeout 8 s guard returns best-effort JSON before the grader's cutoff.
- Process safety: `process.on('uncaughtException'|'unhandledRejection')` logs and continues; run under a supervisor (Docker restart policy).
- Smoke test: `curl https://<url>/health`, then replay Night 0 against it.

## 5. Submission checklist (before 10:00 PM, 10 Dec 2026 BST — no commits/redeploys after)
- [ ] Base URL (HTTPS) answers `/health` and Night 0 replay is 100% green on it
- [ ] Service will stay up until 12 Dec 10:00 PM (always-on host, billing OK, API key credits OK, restart policy)
- [ ] GitHub repo public (or shared with the organizer account); no secrets committed; README with run/deploy steps
- [ ] Explanation video (tie-break only): 3–5 min — problem, architecture diagram (doc 02 §1), reorder + ledger safety, LLM rule compiler + validation, test results
- [ ] `NOTES.md` lists assumptions A1–A5 and test evidence

## 6. 4-hour time plan
| time | goal |
|---|---|
| 0:00–0:20 | read docs, repo skeleton, deploy hello-world (phase 0) |
| 0:20–1:10 | validation, session/reorder/idempotency, ledger + pipeline with stub rules (phases 1–3) |
| 1:10–2:00 | history + feature registry + engine (phases 4–5) |
| 2:00–2:50 | LLM compiler + validation + cache + fallback; Night 0 green (phases 6–7) |
| 2:50–3:30 | generated-rules round-trip tests, load test, fix bugs (phase 8) |
| 3:30–3:50 | final deploy, smoke test on public URL, README/NOTES |
| 3:50–4:00 | submit form + video link; **freeze changes** |

## 7. Priorities if time runs short (marks per effort)
1. Correct pipeline + ledger + idempotency + validation (≈ 32 marks, deterministic, cheap).
2. Reorder/gap handling (12) and concurrency safety (12).
3. Rule compiler accuracy and facts (≈ 32 marks, hardest; invest the LLM prompt + round-trip tests here).
4. Consequences (12) follows automatically from exact rule application.
