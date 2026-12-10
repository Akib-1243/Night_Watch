# PROMPT.md — paste this into your AI coding agent (Claude Code / Cursor / etc.)

You are a senior backend engineer. Build the project in this repository: **Night Watch**, a real-time
fraud rule-engine HTTP service for a hackathon (RUET CSE Fest 2K27, BYTE CITY AI Hackathon, Mission 01).
I have 4 hours. The result must be deployed on a public HTTPS URL and stay up for 48 hours.

FIRST: read `AGENT.md`, then every file in `docs/`, then skim `reference/*.txt` and
`reference/Night_Watch_Night_0.json`. The docs are the plan; the PDFs/text in `reference/` are the source of
truth if they conflict. Do not ask me questions that the documents already answer; for real ambiguities,
pick the documented default, isolate it in `src/config/assumptions.ts`, and log it in `NOTES.md`.

WHAT TO BUILD (one paragraph): a Node/TypeScript service with `GET /health` -> `{"status":"ok"}` and
`POST /decide`. The grader streams events of many simulated banking nights (one `session_id` each). For every
event, return one deterministic JSON decision: put events back in `seq` order (wait at most
`gap_timeout_ms` for a missing one, then give it up), answer duplicates with your first response, keep
per-night state (balances, holds, freezes, history), read the live ruleset written in English (replaced by
`RULES_UPDATE` mid-night) and compile it into exact rules via an LLM compiler with strict validation, compute
all windowed features from the night's history, run the 7-step decision pipeline, and return
`decision / reason_codes / matched_rules / actions / balance_after / facts / explanation` or the exact HTTP
error codes. Every graded field is a check; details are in `docs/01_PROBLEM_SPEC.md`.

HARD CONSTRAINTS
1. Follow rule texts literally; never add fraud logic of your own; undefined things are *missing*.
2. Per-session serial processing in `seq` order; no `await` between funds check and debit. No double-spend
   under 30 parallel requests on one account.
3. Never crash, never non-JSON, never exceed ~7 s per request. Single in-memory instance.
4. Do not hard-code Night 0 answers. Hidden nights differ.
5. Implement features from the declarative registry in `docs/04_FEATURES.md` (data-driven, with unit tests).
6. LLM rule compiler: temperature 0, JSON-schema validated output, keyword allow-list, 2-sample agreement
   check, cache by text hash, pre-compile as soon as an event arrives, hard timeout, deterministic fallback,
   never return 422 (degrade to "missing fact" leaves instead).

WORK PLAN: follow the phases table in `AGENT.md` strictly (0 to 8). After each phase run the tests, commit,
and print a 3-line status. Build the replay harness (`scripts/replay.ts`) early; the milestone is that
replaying `reference/Night_Watch_Night_0.json` matches every field of every expected body (including
`facts`), also with the out-of-order wave `[4,3]` and with duplicates injected.

AFTER PHASE 8: write `README.md` (run, env vars, deploy, architecture in 15 lines), fix anything in
`NOTES.md` that is a risk, then give me: the deployed URL checklist from `docs/05_TESTING_DEPLOY.md`,
the list of assumptions with their confidence, and what you would test next. Be concise in all reports.
