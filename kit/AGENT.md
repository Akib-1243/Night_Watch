# AGENT.md — Night Watch build instructions (read this first)

You are building **Night Watch**: a single deployed HTTPS service (`GET /health`, `POST /decide`) that acts as a
real-time bank fraud rule engine. It is graded by a hidden automated grader, field by field. Correctness and
determinism matter more than features. No UI is needed.

## Read order
1. `docs/01_PROBLEM_SPEC.md` — what the service must do (API, errors, pipeline, ledger). **Authoritative.**
2. `docs/02_ARCHITECTURE.md` — how to structure it (modules, concurrency, reorder buffer).
3. `docs/03_RULE_COMPILER.md` — turning English rules into exact rules.
4. `docs/04_FEATURES.md` — every fact/feature as a declarative registry. Implement it as data, not 50 hand-written functions.
5. `docs/05_TESTING_DEPLOY.md` — tests, deploy, submission checklist, time plan.
6. `reference/` — original PDFs (+ `.txt`) and `Night_Watch_Night_0.json`. If a doc here conflicts with the PDFs, **the PDFs win**; note the conflict in `NOTES.md`.

## Non-negotiable rules
- **Enforce the rule text exactly.** Never add your own fraud checks, even sensible ones. Never compute things the keyword table does not define (they are *missing*).
- **Deterministic:** same night in, same responses out. No randomness, no wall-clock in decisions (use event `ts`; wall-clock is only for gap timeouts).
- **Do not hard-code Night 0.** Hidden nights use other accounts, rulesets and thresholds.
- **State is per `session_id`**, fully isolated. No globals that leak between sessions.
- **Money-safety:** within one session, events are processed strictly in `seq` order, one at a time. Between "check funds" and "apply debit" there must be **no `await`**.
- **Never return 5xx or crash.** Wrap everything; on unexpected internal error return the best-effort valid response (never non-JSON). Never block a request longer than ~7 s.
- Single process, in-memory state, one instance only (no horizontal scaling).
- Secrets (LLM API key) come from env vars; never commit them.

## Stack (default, change only with a reason)
TypeScript, Node 20+, Fastify (or Express), `vitest` for tests, `zod` or hand-written validators. LLM: Anthropic API (`ANTHROPIC_API_KEY`) for the rule compiler, with a deterministic fallback (see doc 03).

## Phases (do in order; each ends with passing tests and a commit)
| # | Deliverable | Done when |
|---|---|---|
| 0 | Repo skeleton, `/health`, `/decide` echo, Dockerfile, deployed once | public HTTPS URL returns `{"status":"ok"}` |
| 1 | Validation + error codes (doc 01 §6) | validation tests pass |
| 2 | Session registry, reorder buffer, idempotency, 409s | reorder/dup tests pass |
| 3 | Ledger + pipeline steps 1–3, 5–7 with a stub rule engine; verdicts; holds; freeze | ledger tests pass |
| 4 | History store + feature registry (doc 04) + built-in facts | feature unit tests pass |
| 5 | Rule engine (eval, ordering, aggregation, `facts` output) | engine tests pass |
| 6 | Rule compiler (LLM + validation + cache; deterministic fallback) | Night 0 compiles to the documented rules |
| 7 | Replay harness: Night 0 matches **every field** of every expected body | `npm run replay` is green |
| 8 | Concurrency/load test (30 parallel requests, many sessions), redeploy, 48 h-safe hosting | load test green on the deployed URL |

## Documented ambiguities (decisions are isolated so they can be flipped in one place)
Put each in `src/config/assumptions.ts` as a named switch with a comment. Defaults:
- **A1 Multi-match aggregation:** the docs never say how the final decision is chosen when several rules match (non-stop rules). Default: `decision = most severe matched decision (DECLINE > HOLD > APPROVE)`; ties → earliest matched. `reason_codes` = reasons of matched rules in evaluation order, de-duplicated, `NONE` dropped (`["NONE"]` if empty). If **no** rule matched: the ruleset `default` (decision + reason). Night 0 only exercises a single match, so it cannot confirm this. Keep alternatives (`FIRST_MATCH`, `LAST_MATCH`) behind the switch.
- **A2 Duplicate detection:** same `seq` + same payload ⇒ replay stored response. Compare canonical JSON **excluding `received_at`** (network delay may differ) and excluding unknown extra fields. Different ⇒ 409 `PAYLOAD_MISMATCH`.
- **A3 Gap timeout:** the timer starts when an event first has to wait for a lower missing `seq`. On expiry, all missing seqs below the lowest buffered seq are *given up* (never wait again; late copies ⇒ 409 `STALE_SEQ`). Use `config.gap_timeout_ms`.
- **A4 Validation order:** parse → type/envelope/fields → session/account existence → duplicate/mismatch/stale. Each invalid test event has exactly one problem, so order rarely matters.
- **A5 `balance_after`:** present on every money event response (incl. declines = unchanged available balance), absent/null otherwise.

## Working style
- Small commits, one phase per commit. Keep `NOTES.md` with every assumption, surprise and spec conflict you hit.
- Write the test first when the spec gives exact numbers (features, pipeline, ledger).
- When something is unclear: re-read the PDF text in `reference/`, then pick the safest reading, isolate it, note it in `NOTES.md`.
- Keep docs short and current; a README with run/deploy instructions is required for submission.
