# 04 — Facts & features registry (implement as data)

Generic definition: `Feature = {kind, types, key, windowMin?, filter?, field?, includeCurrent, empty}`.
- **key**: the current event must have a value at the key (else feature = missing/`null`); a past event counts only if it has the *same value* at the key. A past event with no value at the key never counts (e.g. LOGIN has no `account_id`; MFS_CASHOUT has no `device_id`/`counterparty`).
- **window W**: past event `ts ∈ [t−W·60s, t]` (both ends included); `t` = current event's `ts`.
- **includeCurrent=true**: the current event also counts if its type is in `types`, it passes `filter`, and it has the key/field. Compute over history ∪ {current}.
- **history** = valid, new, processed events of this night (every decision), seq order. Features see events from before a RULES_UPDATE too.
- `OUT4` = TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY.
- Computed only for events reaching the rule engine (pipeline step 4), and only needed if some enabled rule reads them (but `facts` must list every one that is read).
- Kinds: `count`; `sum(amount)` (skip events without amount; 0 if none); `max(amount)` (missing if none); `distinct(field)` (type-sensitive values; 0 if none); `last(field)` (latest earlier event; missing if none or field absent); `minsSince` (floor((t−t_last)/60); missing if none).

## Count / sum / max / distinct
| keyword | kind | field | types | key | W | filter | incl. current | empty |
|---|---|---|---|---|---|---|---|---|
| f.agents_90m | distinct | event.agent_id | MFS_CASHOUT | account_id | 90 | – | yes | 0 |
| f.bills_20m | count | – | BILL_PAY | account_id | 20 | – | no | 0 |
| f.card_30m | count | – | CARD_TXN | card_id | 30 | – | no | 0 |
| f.card_cnt_5m | count | – | CARD_TXN | card_id | 5 | – | no | 0 |
| f.card_count_10m | count | – | CARD_TXN | card_id | 10 | – | no | 0 |
| f.card_txn_15m | count | – | CARD_TXN | card_id | 15 | – | no | 0 |
| f.card_max_120m | max | amount | CARD_TXN | card_id | 120 | – | **yes** | missing |
| f.card_max_30m | max | amount | CARD_TXN | card_id | 30 | – | no | missing |
| f.cash_count_60m | count | – | MFS_CASHOUT | **customer.id** | 60 | – | no | 0 |
| f.cash_max_45m | max | amount | MFS_CASHOUT | account_id | 45 | – | no | missing |
| f.cashouts_10m | count | – | MFS_CASHOUT | account_id | 10 | – | no | 0 |
| f.cp_senders_30m | distinct | event.account_id | TRANSFER | counterparty.account_id | 30 | – | **yes** | 0 |
| f.cust_amt_60m | sum | amount | TRANSFER, LOGIN | customer.id | 60 | – | no | 0 |
| f.dev_big_60m | count | – | TRANSFER, MFS_CASHOUT | device_id | 60 | amount ≥ 10000 | no | 0 |
| f.dev_fail_30m | count | – | LOGIN | device_id | 30 | success == false | no | 0 |
| f.dev_people_60m | distinct | customer.id | LOGIN, TRANSFER | device_id | 60 | – | no | 0 |
| f.devices_60m | distinct | device_id | LOGIN | customer.id | 60 | – | no | 0 |
| f.failed_25m | count | – | LOGIN | customer.id | 25 | success == false | no | 0 |
| f.failed_logins_{20,30,45,60}m | count | – | LOGIN | customer.id | N | success == false | no | 0 |
| f.out_cnt_60m | count | – | OUT4 | account_id | 60 | – | no | 0 |
| f.out_count_{10,15,20,25,30}m | count | – | OUT4 | account_id | N | – | no | 0 |
| f.out_new_sum_90m | sum | amount | TRANSFER | account_id | 90 | counterparty.first_seen missing/null | no | 0 |
| f.out_sum_30m_inc | sum | amount | OUT4 | account_id | 30 | – | **yes** | 0 |
| f.out_sum_{15,30,60,90}m | sum | amount | OUT4 | account_id | N | – | no | 0 |
| f.payers_60m | distinct | event.account_id | TRANSFER | counterparty.account_id | 60 | – | no | 0 |
| f.senders_15m | distinct | event.account_id | TRANSFER | counterparty.account_id | 15 | – | **yes** | 0 |
| f.senders_to_cp_60m | distinct | event.account_id | TRANSFER | counterparty.account_id | 60 | – | **yes** | 0 |
| f.small_card_10m | count | – | CARD_TXN | card_id | 10 | amount ≤ 100 | no | 0 |
| f.tr_max_60m | max | amount | TRANSFER | account_id | 60 | – | no | missing |

Watch the near-duplicates: `f.cash_count_60m` is keyed by **customer**, `f.cashouts_10m` and `f.cash_max_45m` by **account**; `f.payers_60m` excludes the current event while `f.senders_to_cp_60m`/`f.senders_15m`/`f.cp_senders_30m` include it; `f.card_max_120m` includes current, `f.card_max_30m` does not. `window {N}` sets are closed: other windows are undefined ⇒ missing fact.

## Last-value / minutes-since (no window)
| keyword | kind | field / event | types | key | filter | empty |
|---|---|---|---|---|---|---|
| f.last_memo | last | event.memo | TRANSFER | account_id | – | missing (also if that event has no memo) |
| f.last_out_memo | last | event.memo | TRANSFER, MFS_CASHOUT | account_id | – | missing (also if no memo) |
| f.last_reset_method | last | event.method | PASSWORD_RESET | customer.id | – | missing |
| f.new_device | last | event.new_device_id | DEVICE_CHANGE | customer.id | – | missing |
| f.mins_since_device_change | minsSince | – | DEVICE_CHANGE | customer.id | – | missing |
| f.mins_since_fail | minsSince | – | LOGIN | customer.id | success == false | missing |
| f.mins_since_login | minsSince | – | LOGIN | customer.id | success == true | missing |
| f.mins_since_out | minsSince | – | OUT4 | account_id | – | missing |
| f.mins_since_reset | minsSince | – | PASSWORD_RESET | customer.id | – | missing |
| f.mins_since_sim_swap | minsSince | – | SIM_SWAP | customer.id | – | missing |

"last" = latest earlier event of those types with the same key; if that latest event lacks the field (e.g. memo null) the value is missing — do **not** fall back to an older event.

## Built-in facts (money-out events only unless noted)
`account.balance`, `txn.hour`, `txn.geo_is_home`, `txn.amount_pct_of_monthly_avg`; TRANSFER only: `counterparty.is_new`, `counterparty.first_seen_days`, `counterparty.confirmed_fraud`, `counterparty.mins_since_beneficiary_add`. Details in doc 03 §3. Every other event type ⇒ missing.

## Unit tests (must exist)
For each row: a tiny history fixture asserting (a) boundary inclusion at exactly `t−W` and `t`, (b) just outside the window, (c) wrong key not counted, (d) current-event inclusion rule, (e) empty value, (f) a declined/held earlier event still counts, (g) feature read by a rule introduced via RULES_UPDATE sees pre-update history.
