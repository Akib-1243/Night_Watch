# Night Watch — agent kit

Files for an AI coding agent. Start with `PROMPT.md` (paste into the agent), which points to `AGENT.md`.

| file | purpose |
|---|---|
| `PROMPT.md` | the kickoff prompt to paste |
| `AGENT.md` | rules, phases, documented assumptions |
| `docs/01_PROBLEM_SPEC.md` | API, schema, errors, pipeline, ledger |
| `docs/02_ARCHITECTURE.md` | modules, session actor, reorder buffer, concurrency |
| `docs/03_RULE_COMPILER.md` | rule language, engine semantics, LLM+fallback compiler |
| `docs/04_FEATURES.md` | declarative feature registry |
| `docs/05_TESTING_DEPLOY.md` | tests, deploy, submission, time plan |
| `reference/` | original PDFs, extracted text, Night 0 |

Put these files at the root of a new repo, then run the agent.
