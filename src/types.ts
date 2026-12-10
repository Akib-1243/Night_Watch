/**
 * Core domain types for Night Watch.
 * Mirrors Problem Statement §7 (request schema), §8 (response schema) and
 * Rule Language §1 (compiled rule language).
 */

export type Decision = 'APPROVE' | 'HOLD' | 'DECLINE' | 'ACK';

export type ReasonCode =
  | 'ACCOUNT_TAKEOVER'
  | 'MULE_ACTIVITY'
  | 'SOCIAL_ENGINEERING_SCAM'
  | 'CARD_TESTING'
  | 'DORMANT_REACTIVATION'
  | 'NONE'
  | 'ACCOUNT_FROZEN'
  | 'INSUFFICIENT_FUNDS'
  | 'HOLD_CAPACITY_EXCEEDED';

export type FraudReason =
  | 'ACCOUNT_TAKEOVER'
  | 'MULE_ACTIVITY'
  | 'SOCIAL_ENGINEERING_SCAM'
  | 'CARD_TESTING'
  | 'DORMANT_REACTIVATION'
  | 'NONE';

export type ErrorCode =
  | 'MALFORMED_JSON'
  | 'MISSING_FIELD'
  | 'INVALID_FIELD'
  | 'UNKNOWN_TYPE'
  | 'UNKNOWN_SESSION'
  | 'UNKNOWN_ACCOUNT'
  | 'PAYLOAD_MISMATCH'
  | 'STALE_SEQ'
  | 'COMPILATION_FAILED';

export type EventType =
  | 'SESSION_START'
  | 'SESSION_END'
  | 'RULES_UPDATE'
  | 'LOGIN'
  | 'SIM_SWAP'
  | 'DEVICE_CHANGE'
  | 'PASSWORD_RESET'
  | 'BENEFICIARY_ADD'
  | 'TRANSFER'
  | 'MFS_CASHOUT'
  | 'CARD_TXN'
  | 'BILL_PAY'
  | 'SALARY_CREDIT'
  | 'REMITTANCE_IN'
  | 'ANALYST_VERDICT';

export const EVENT_TYPES: EventType[] = [
  'SESSION_START',
  'SESSION_END',
  'RULES_UPDATE',
  'LOGIN',
  'SIM_SWAP',
  'DEVICE_CHANGE',
  'PASSWORD_RESET',
  'BENEFICIARY_ADD',
  'TRANSFER',
  'MFS_CASHOUT',
  'CARD_TXN',
  'BILL_PAY',
  'SALARY_CREDIT',
  'REMITTANCE_IN',
  'ANALYST_VERDICT',
];

export const MONEY_IN_TYPES: EventType[] = ['SALARY_CREDIT', 'REMITTANCE_IN'];
export const MONEY_OUT_TYPES: EventType[] = [
  'TRANSFER',
  'MFS_CASHOUT',
  'CARD_TXN',
  'BILL_PAY',
];
/** OUT4 - the four outgoing payment kinds, per doc 04. */
export const OUT4: EventType[] = MONEY_OUT_TYPES;

export function isMoneyIn(type: string): boolean {
  return (MONEY_IN_TYPES as string[]).includes(type);
}

export function isMoneyOut(type: string): boolean {
  return (MONEY_OUT_TYPES as string[]).includes(type);
}

export function isMoneyEvent(type: string): boolean {
  return isMoneyIn(type) || isMoneyOut(type);
}

export interface Customer {
  id: string;
  segment: string;
  age_band: string;
  account_age_days: number;
  last_active_days: number;
  avg_monthly_out: number;
  home_geo: string;
}

export interface Counterparty {
  account_id: string;
  bank: string;
  name: string;
  /** Date (YYYY-MM-DD) or null. The key itself is required. */
  first_seen: string | null;
}

export interface Beneficiary {
  account_id: string;
  bank: string;
  name: string;
}

export interface Merchant {
  id: string;
  category: string;
  country: string;
}

export interface AccountConfig {
  account_id: string;
  customer_id: string;
  balance: number;
}

export interface RuleInput {
  id: string;
  priority: number;
  enabled: boolean;
  text: string;
}

export interface RulesetInput {
  version: string;
  default: { decision: string; reason: string };
  rules: RuleInput[];
}

export interface SessionConfig {
  night_start: string;
  night_end: string;
  hold_capacity_per_hour: number;
  gap_timeout_ms: number;
  accounts: AccountConfig[];
  rules: RulesetInput;
}

/** The wire event as received (extra unknown fields are ignored). */
export interface NightEvent {
  session_id: string;
  seq: number;
  type: EventType;
  ts: string;
  received_at: string;
  // optional per-type payloads
  config?: SessionConfig;
  rules?: RulesetInput;
  customer?: Customer;
  account_id?: string;
  amount?: number;
  rail?: string;
  device_id?: string;
  geo?: string;
  counterparty?: Counterparty;
  beneficiary?: Beneficiary;
  merchant?: Merchant;
  agent_id?: string;
  card_id?: string;
  entry_mode?: string;
  biller_category?: string;
  source?: string;
  source_country?: string;
  success?: boolean;
  old_device_id?: string;
  new_device_id?: string;
  method?: string;
  ref_seq?: number;
  verdict?: string;
  memo?: string | null;
  [key: string]: unknown;
}

export interface Action {
  type: 'FREEZE';
  account_id: string;
}

export interface DecisionResponse {
  decision: Decision;
  reason_codes: ReasonCode[];
  matched_rules: string[];
  actions: Action[];
  balance_after?: number;
  facts?: Record<string, unknown>;
  explanation?: string;
}

export interface ErrorResponse {
  error: ErrorCode;
}

/* ------------------------------------------------------------------ */
/* Compiled rule language (Rule Language §1.3, §1.4)                    */
/* ------------------------------------------------------------------ */

export type Op =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'not_in'
  | 'contains_any'
  | 'is_missing';

export type Cond =
  | { fact: string; op: Op; value?: unknown }
  | { all: Cond[] }
  | { any: Cond[] }
  | { not: Cond };

export interface CompiledRule {
  id: string;
  priority: number;
  enabled: boolean;
  when: Cond;
  then: { decision: 'APPROVE' | 'HOLD' | 'DECLINE'; reason: FraudReason; freeze: boolean };
  stop: boolean;
}

export interface CompiledRuleset {
  version: string;
  default: { decision: 'APPROVE' | 'HOLD' | 'DECLINE'; reason: FraudReason };
  rules: CompiledRule[];
}
