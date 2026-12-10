# Night Watch Notes

## Assumptions

- **A1**: When multiple rules match, most-severe decision wins. Ties use the earliest matched rule. This is isolated in `src/config/assumptions.ts`.
- **A2**: Duplicate identity is based on canonical JSON excluding `received_at` and unknown extra fields. A replay with the same payload returns its stored response; a mismatch returns `PAYLOAD_MISMATCH`.
- **A3**: The gap timer begins when an event waits for a missing lower sequence. Missing lower sequences are given up when the timer expires.
- **A4**: Validation is parse -> envelope/type/fields -> session/account existence -> duplicate/mismatch/stale.
- **A5**: `balance_after` is included on every money-event response, including declines.

## Surprises and conflicts

- The kit is a distilled specification; no conflicting PDF decision has been found in implementation-tested paths.
- Unknown rule facts are preserved as missing-fact leaves, rather than converted into a compilation failure.
- Hidden rule compilation always degrades to a never-matching leaf or deterministic fallback; `COMPILATION_FAILED` is not used.

## Test evidence

- `npm run build`: passes.
- `npm test`: 94 tests pass.
- Night 0 replay: passes all deliveries.
- Night 0 duplicate and shuffle replay: passes.
- Reorder, ledger, validation, feature, engine, concurrency, and compiler suites pass.
