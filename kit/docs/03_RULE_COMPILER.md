# 03 — Rule language, engine and compiler

## 1. Compiled form (target of the compiler)
```ts
type Cond =
 | {fact:string; op:'eq'|'neq'|'gt'|'gte'|'lt'|'lte'|'in'|'not_in'|'contains_any'|'is_missing'; value?:any}
 | {all:Cond[]} | {any:Cond[]} | {not:Cond};
type Rule = {id:string; priority:number; enabled:boolean; when:Cond;
             then:{decision:'APPROVE'|'HOLD'|'DECLINE'; reason:Reason; freeze:boolean}; stop:boolean};
type Ruleset = {version:string; default:{decision:string; reason:string}; rules:Rule[]};
```
Input per rule: `{id, priority, enabled, text}` — `text` is English and holds the condition, outcome and stop flag. `id/priority/enabled/default/version` are JSON (never parsed from text). Texts never contain code names or rule ids.

## 2. Engine semantics (exact)
- Skip `enabled:false`. Order by `priority` asc, then `id` asc by code point.
- Leaf: for every operator except `is_missing`, a leaf is **false** if the fact is missing/null or of a type the operator/value does not accept — including `neq` and `not_in`. `not` then flips it (intended).
- `eq/neq`: same JSON type required; strings case-sensitive, no trim. Booleans are not numbers (`true` ≠ `1`).
- `gt/gte/lt/lte`: fact must be a number (value integer). Numbers are whole, may exceed 32 bits.
- `in/not_in`: array; elements of another type never equal the fact. Empty array: `in`=false, `not_in`=true (when fact present).
- `contains_any`: fact must be a string; NFC-normalize + lowercase both sides; substring match; empty list = false; an empty-string element matches any present string.
- `is_missing`: true iff fact missing or null.
- `all([])`=true, `any([])`=false.
- Unknown fact keyword ⇒ missing.
- A matching rule is appended to `matched_rules`; if its `stop` is true, evaluation ends. A non-matching stop rule has no effect.
- Final decision / reasons: see assumption **A1** in `AGENT.md` (most severe wins; reasons in evaluation order, dedup, drop NONE). No match ⇒ ruleset `default`.
- Freeze (pipeline step 6): final decision DECLINE and any matched rule with `then.decision==='DECLINE' && then.freeze`.
- `facts` output: union of non-`event.*` keywords read by **all enabled rules** (not only the evaluated ones); value or `null`.

## 3. Fact kinds
1. `event.<dotted.path>`: any field of the current event (`event.amount`, `event.rail`, `event.memo`, `event.customer.segment`, `event.merchant.country`, `event.success`, …). Absent/null ⇒ missing; `""` is present; arrays not addressable.
2. Built-ins: `account.balance` (available balance *just before* this event), `txn.hour` (Dhaka 0–23), `txn.geo_is_home` (geo === customer.home_geo; missing if no geo), `txn.amount_pct_of_monthly_avg` = `floor(amount*100 / max(1, avg_monthly_out))`, `counterparty.is_new` (TRANSFER only; first_seen null), `counterparty.first_seen_days`, `counterparty.confirmed_fraud`, `counterparty.mins_since_beneficiary_add` (TRANSFER only; whole minutes since the customer's latest BENEFICIARY_ADD whose `beneficiary.account_id` equals `counterparty.account_id`; missing if never). All built-ins are money-out only except where stated; missing elsewhere.
3. Features `f.*`: see `04_FEATURES.md`.

## 4. How the desk speaks (what the compiler must understand)
Every text = **condition + outcome + stop**, any order, any wording, but these conventions always hold:
- Names are by *meaning*, never by code ("the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 10 minutes before this one" ⇒ `f.out_count_10m`). Pick the single keyword whose definition fits exactly (event types, key, window, filter, "current counts?").
- Numbers are digits exactly as in the rule ("50000", "60", "-5"). Types named when mismatched: "the number 1", "the string \"7000\"", `true`, `false`, `null`.
- Open-text values in double quotes, verbatim (case, spacing, Bangla): `"Cash"`, `"GROCERY"`.
- Enum values may be plain words: rails ("sent by RTGS"), segments ("elderly customers" ⇒ `ELDERLY`), age bands ("aged 60 or more" ⇒ `"60+"`), entry modes, verdicts.
- Boundaries: gte = "X or more", "at least X"; lte = "X or less", "no more than X"; gt = "more than X"; lt = "less than X". Never "over/under/above/below/up to/within/between/around".
- neq = "is not equal to", "is something other than". `not` = "it is not the case that …" over one whole group. is_missing = "is missing or null". "Unless" is never used.
- Lists: "is one of", "is none of" (also for 1 element); contains_any = "contains any of these, ignoring case: …". Empty list/group said explicitly ("one of an empty list of values, which is never true", "all of an empty list of conditions are met, which is always true").
- Grouping never a bare "A and B or C": "both … and …", "either … or …", "all of these: …", "any one of these: …", spoken lists ("three things: …").
- Nothing extra: every part is said and nothing else is implied.
- Outcome words: decision = "approve it" / "hold it (for the analysts)" / "decline it"; reason = "as an account takeover | mule activity | a social engineering scam | card testing | a dormant reactivation | with no fraud reason"; freeze = "and freeze the account" (absent ⇒ false); stop = "and don't check any further rules" (true) / "and keep checking the rest" (false), always said.
- A text may mention something the table does not define (risk score, an unsupported window): the leaf becomes a **missing fact** (e.g. `{"fact":"unknown.x","op":"gte","value":5}` which is false). Never compute it yourself and never fail the whole ruleset because of it.
- Context (reason codes, memo meaning) never overrides the text; enforce the text even when it looks wrong.

Worked example (Night 0, `R-ATO-02`): "decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee … never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment … in the 10 minutes before this one. Once that matches, don't check any further rules." ⇒
```json
{"id":"R-ATO-02","when":{"all":[
  {"fact":"f.mins_since_sim_swap","op":"lte","value":60},
  {"fact":"counterparty.is_new","op":"eq","value":true},
  {"any":[{"fact":"event.amount","op":"gte","value":50000},{"fact":"f.out_count_10m","op":"gte","value":1}]}]},
 "then":{"decision":"DECLINE","reason":"ACCOUNT_TAKEOVER","freeze":true},"stop":true}
```
Note "it's a transfer to a payee…" compiles to `counterparty.is_new eq true` only (that fact exists only on transfers, so the transfer condition is implied). Do **not** add `event.type eq TRANSFER` unless the text says it is a transfer *without* a new-payee phrase; "Nothing extra" means the text lists every condition, so compile what is said.

## 5. Compiler design (hybrid, in this order)
**Goal:** ≥99% correct compilation of hidden, freely-worded texts within ~5 s per ruleset, never 422.

1. **Cache** by `sha256(text)` per rule (global cache is fine; compiled rules are pure).
2. **LLM compile (primary).** One call per rule, all rules of a ruleset in parallel (`Promise.all`), `temperature 0`, hard timeout 4 s, model = fast Claude (e.g. Sonnet/Haiku class), output **JSON only** matching the schema in §6.
   - System prompt = conventions of §4 + the **full keyword table** from `reference/Night_Watch_Rule_Language.txt` (facts, features with definitions, outcome words) + 4–6 few-shot examples (the two Night 0 texts, plus hand-written ones covering `not`, `is_missing`, list ops, `contains_any`, number-vs-string types, `neq` on a missing fact).
   - Ask the model to first output a short `reasoning` array mapping each phrase → keyword (kept for logs; ignored by the engine), then `when/then/stop`.
3. **Validate** (no LLM): schema check; every `fact` must be in the allow-list (`event.*` paths, built-ins, `f.*` incl. `{N}` windows 20/30/45/60, 10/15/20/25/30, 15/30/60/90); operator/value type match; nesting ≤5; freeze only on DECLINE; reason ∈ enum. On unknown fact ⇒ keep as a missing-fact leaf (do not drop the rule).
4. **Self-consistency:** run a second independent sample (different instruction order / paraphrased prompt). Compare canonical forms (sort `all/any` children, normalize synonyms). If equal ⇒ accept. If not ⇒ run a third "adjudicator" call that sees both candidates and the text, picks/fixes. Budget the whole thing in 5 s; on budget overrun, use the first valid sample.
5. **Round-trip check (cheap, local):** regenerate English from the compiled rule with templates and compare *numbers, quoted strings and enum words* against those in the original text (multiset equality). Mismatch ⇒ re-ask with the diff highlighted.
6. **Deterministic fallback:** a regex/grammar parser (`deterministic.ts`) for the most frequent convention phrases (see §7). Use it when the LLM fails/times out, and as a *cross-check* in tests.
7. **Never 422.** If everything fails, compile that rule as `when: {fact:"__uncompiled",op:"eq",value:true}` (never matches), log loudly. (An uncompiled rule costs less than a 422 that fails the event and breaks the ruleset.)

Pre-compile as soon as `SESSION_START`/`RULES_UPDATE` arrives (even out of order). Keep a tiny warm-up compile at boot so the first call isn't cold.

## 6. LLM output schema
```json
{"reasoning":[{"phrase":"...","keyword":"f.out_count_10m"}],
 "when":{...Cond...},
 "then":{"decision":"DECLINE","reason":"ACCOUNT_TAKEOVER","freeze":true},
 "stop":true}
```

## 7. Deterministic parser: phrase table (starter)
Split text into condition sentence + outcome clause (outcome contains "approve it|hold it|decline it", "as … / with no fraud reason", "freeze the account", "don't check any further rules|keep checking the rest"). Condition grammar: `both X and Y` / `either X or Y` / `all of these:` / `any one of these:` / `N things:` / `it is not the case that …` + leaf phrases: "<keyword meaning> is|are <cmp> <value>". Maintain a dictionary `meaning-regex → keyword` built from the keyword table (one entry per keyword, with window numbers captured). Use it for unit tests of the LLM output, and as the offline fallback.

## 8. Testing the compiler without hidden data
- `scripts/gen-rule-texts.ts`: generate random compiled rules (random facts from the table, ops, values, nesting ≤3) and **render them to English with the conventions of §4** (several phrasing variants per operator/outcome). Compile the text back and assert canonical equality. Aim for ≥200 random rules, measure accuracy per operator and per feature family; fix prompt/dictionary until ≥99%.
- Add Night 0's two rulesets as fixtures with the exact compiled rules from the PDF (§1.7).
- Add adversarial fixtures: "the number 1" vs `true`, `"7000"` string vs 7000, `neq` with missing facts, `not_in` empty list, `contains_any` with Bangla, quoted values containing commas, nested `not`.
