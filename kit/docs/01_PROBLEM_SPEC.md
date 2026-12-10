# 01 — Problem spec (distilled; PDFs in `reference/` win on conflict)

## 1. Endpoints
- `GET /health` → 200 `{"status":"ok"}`. Grader waits up to 90 s for it before the first night.
- `POST /decide` → one event in, one response out, synchronously. Per-request timeout **8 s** (includes waiting for a missing earlier event and compiling rules).

HTTP rules: 200 + valid body is compared field by field. 400/409 + `{"error":CODE}` is correct only if that is the expected answer. 422 `COMPILATION_FAILED` is **never** the expected answer (avoid it). Anything else (5xx, non-JSON, timeout) fails all checks of that event.

## 2. Night model
- One `session_id` = one night; nights are isolated and several run concurrently.
- Events numbered `seq = 1..N`; `seq 1` = `SESSION_START` (sent alone, grader waits for its ACK); `seq N` = `SESSION_END`.
- Events may arrive out of order (stagger ≤100 ms in a wave), duplicated, late, or never. `ts` is strictly increasing with `seq`. `received_at` is noise: never used.
- Gap timeout: `config.gap_timeout_ms` (1500). A late copy of a dropped event arrives ≥4 s after its slot was given up → must get 409 `STALE_SEQ`.
- Burst: up to ~30 concurrent requests (often same account).

## 3. Event types and fields
Envelope (all): `session_id, seq, type, ts, received_at`. Timestamps `YYYY-MM-DDTHH:MM:SS+06:00`.

| type | extra required fields |
|---|---|
| SESSION_START | `config` {night_start, night_end, hold_capacity_per_hour, gap_timeout_ms, accounts[{account_id,customer_id,balance}], rules} |
| SESSION_END | – |
| RULES_UPDATE | `rules` (complete replacement ruleset) |
| LOGIN | customer, device_id, geo, success(bool) |
| SIM_SWAP | customer |
| DEVICE_CHANGE | customer, old_device_id, new_device_id |
| PASSWORD_RESET | customer, device_id, method |
| BENEFICIARY_ADD | customer, beneficiary{account_id,bank,name} |
| TRANSFER | customer, account_id, amount, rail(NPSB/BEFTN/RTGS/INTERNAL), device_id, geo, counterparty{account_id,bank,name,first_seen(date\|null, key required)}, memo(optional/null) |
| MFS_CASHOUT | customer, account_id, amount, agent_id, geo, memo(optional) |
| CARD_TXN | customer, account_id, amount, card_id, merchant{id,category,country}, entry_mode(ONLINE/POS) |
| BILL_PAY | customer, account_id, amount, biller_category |
| SALARY_CREDIT | customer, account_id, amount, source |
| REMITTANCE_IN | customer, account_id, amount, source_country |
| ANALYST_VERDICT | ref_seq(int), verdict(FRAUD/LEGIT) |

`customer` = {id, segment(STUDENT/SALARIED/BUSINESS/ELDERLY/EXPAT_FAMILY/GENERAL), age_band(18-25/26-35/36-45/46-59/60+), account_age_days, last_active_days, avg_monthly_out (may be 0), home_geo}. Profile never changes in a night. Each customer owns exactly one account. Unlisted extra fields: ignore.

**Money-in:** SALARY_CREDIT, REMITTANCE_IN. **Money-out:** TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY. **Money events** = both.

## 4. Response
```json
{ "decision":"APPROVE|HOLD|DECLINE|ACK", "reason_codes":[...], "matched_rules":[...], "actions":[], 
  "balance_after":123, "facts":{...}, "explanation":"..." }
```
- Non-money events: exactly `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}` (this includes SESSION_START, RULES_UPDATE, ANALYST_VERDICT, SESSION_END).
- Money-in: APPROVE, `["NONE"]`, `[]`, `[]`, `balance_after`, `explanation`.
- `facts` (only for events that reached the rule engine): value of **every built-in fact and feature read by any enabled rule of the live ruleset** (even rules skipped by an earlier `stop`), `null` if missing. Do **not** include `event.*` fields, disabled rules' facts, or unread features. Responses from steps 2–3 may send `{}`.
- `explanation`: required on money events, free text, not scored.
- Reason codes: ACCOUNT_TAKEOVER, MULE_ACTIVITY, SOCIAL_ENGINEERING_SCAM, CARD_TESTING, DORMANT_REACTIVATION, NONE (rules); ACCOUNT_FROZEN, INSUFFICIENT_FUNDS, HOLD_CAPACITY_EXCEEDED (system only).

## 5. Decision pipeline (money events, valid & new)
1. **Money in** → credit (even if frozen) → APPROVE `["NONE"]`. No rules.
2. **Frozen** account (money-out) → DECLINE `["ACCOUNT_FROZEN"]`, matched `[]`, actions `[]`.
3. **Funds**: available balance < amount → DECLINE `["INSUFFICIENT_FUNDS"]`, matched `[]`, actions `[]`.
4. **Rule engine** on live ruleset (doc 03). Result: decision, reason_codes, matched_rules.
5. **Hold capacity**: decision HOLD and this hour's capacity used → decision APPROVE, `reason_codes=["HOLD_CAPACITY_EXCEEDED"]`; `matched_rules` unchanged. Capacity: ≤ `hold_capacity_per_hour` *final* HOLDs per Dhaka clock hour of the event's `ts`; never refunded (not even after an analyst verdict); converted-to-APPROVE holds don't consume it.
6. **Freeze**: final decision DECLINE **and** any matched rule with `then.decision=DECLINE` has `freeze:true` → `actions=[{"type":"FREEZE","account_id":<id>}]`, account frozen for the rest of the night. Otherwise `actions=[]`.
7. **Apply & store**: APPROVE debits; HOLD reserves (lowers available balance); DECLINE nothing. Set `balance_after` = available balance after. Store the response under `seq`.
- Approved INTERNAL transfer credits the receiving A- account immediately (even if frozen); a held one credits it only on later LEGIT.

## 6. Errors (HTTP status + `{"error":CODE}`)
| status | code | when |
|---|---|---|
| 400 | MALFORMED_JSON | body not valid JSON or not an object |
| 400 | MISSING_FIELD | required field absent **or null** (`memo` optional; `counterparty.first_seen` key must exist, may be null) |
| 400 | INVALID_FIELD | wrong type/impossible value: non-integer or ≤0 amount, unknown rail/enum, malformed ts, etc. |
| 400 | UNKNOWN_TYPE | `type` not in the list |
| 400 | UNKNOWN_SESSION | no SESSION_START seen for `session_id` |
| 400 | UNKNOWN_ACCOUNT | money event `account_id`, or INTERNAL `counterparty.account_id`, not in `config.accounts` |
| 409 | PAYLOAD_MISMATCH | existing `seq` arrives with a different payload |
| 409 | STALE_SEQ | event arrives after the night moved past its seq without it (given up) |
| 422 | COMPILATION_FAILED | only SESSION_START / RULES_UPDATE; takes the seq's turn; **never expected** |

An invalid (400) event changes no state, is not stored, does **not** consume its seq (a valid one with that seq may come later).

## 7. Analyst verdicts (`ANALYST_VERDICT{ref_seq,verdict}`) — response is the plain ACK
- Stored decision of `ref_seq` was **HOLD** and still open: FRAUD → release reserved amount to sender; LEGIT → capture (final debit) and, for INTERNAL transfer, credit the receiver.
- Any other case (not HOLD, already resolved, never processed, given up, future, non-money) → no money effect.
- FRAUD on a **TRANSFER** (whatever its decision) marks `counterparty.account_id` as confirmed fraudster for the rest of the night: every later TRANSFER to it has `counterparty.confirmed_fraud = true`. Repeats change nothing.

## 8. Scoring (100 marks) and what it implies
Facts & features 18 · Rule engine 14 · Concurrency 12 · Out-of-order 12 · Consequences (Taka saved) 12 · Ledger 10 · Idempotency 9 · Validation 7 · Isolation 6.
Graded fields per event: status/error, decision, reason_codes, matched_rules, actions, balance_after, each `facts` value. Scoring is against *your own* night (after a wrong answer, later answers are compared with what a correct service would answer given your earlier answers). A duplicate must repeat your first answer. Taka saved = fraud Taka held/declined − 1.5 × legit Taka held/declined, vs. the exact official rules (=1.0).
Tie-breaks: total score → Taka saved → explanation video.
