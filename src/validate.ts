/**
 * Request validation (doc 01 §6, Problem Statement §8.4).
 *
 * Validation order (assumption A4):
 *   parse -> type/envelope/fields -> session/account existence -> duplicate/mismatch/stale
 *
 * An invalid (400) event changes no state, is not stored and does NOT consume
 * its seq: a valid event with the same seq may arrive later.
 */

import {
  EVENT_TYPES,
  type ErrorCode,
  type NightEvent,
  type EventType,
} from './types.js';
import { parseTs } from './util/time.js';

export type ValidationResult =
  | { ok: true; event: NightEvent; tsEpoch: number }
  | { ok: false; status: 400 | 409; error: ErrorCode };

const RAILS = ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'];
const ENTRY_MODES = ['ONLINE', 'POS'];
const SEGMENTS = ['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'];
const AGE_BANDS = ['18-25', '26-35', '36-45', '46-59', '60+'];
const VERDICTS = ['FRAUD', 'LEGIT'];

function fail(error: ErrorCode): ValidationResult {
  return { ok: false, status: 400, error };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

/** A required field must be present and not null. */
function required(obj: Record<string, unknown>, field: string): { ok: true } | { ok: false } {
  if (!Object.prototype.hasOwnProperty.call(obj, field)) return { ok: false };
  const value = obj[field];
  if (value === null || value === undefined) return { ok: false };
  return { ok: true };
}

function requiredString(
  obj: Record<string, unknown>,
  field: string,
): { ok: true; value: string } | { ok: false } {
  if (required(obj, field).ok !== true) return { ok: false };
  const value = obj[field];
  if (!isNonEmptyString(value)) return { ok: false };
  return { ok: true, value };
}

function requiredInt(
  obj: Record<string, unknown>,
  field: string,
  opts: { min?: number } = {},
): { ok: true; value: number } | { ok: false } {
  if (required(obj, field).ok !== true) return { ok: false };
  const value = obj[field];
  if (!isWholeNumber(value)) return { ok: false };
  if (opts.min !== undefined && value < opts.min) return { ok: false };
  return { ok: true, value };
}

function requiredBool(
  obj: Record<string, unknown>,
  field: string,
): { ok: true; value: boolean } | { ok: false } {
  if (required(obj, field).ok !== true) return { ok: false };
  const value = obj[field];
  if (typeof value !== 'boolean') return { ok: false };
  return { ok: true, value };
}

function requiredEnum(
  obj: Record<string, unknown>,
  field: string,
  allowed: string[],
): { ok: true; value: string } | { ok: false } {
  if (required(obj, field).ok !== true) return { ok: false };
  const value = obj[field];
  if (typeof value !== 'string' || !allowed.includes(value)) return { ok: false };
  return { ok: true, value };
}

/**
 * Validate the customer block. All fields are required (Problem Statement §7.5).
 */
function validateCustomer(value: unknown): { ok: true; value: Record<string, unknown> } | { ok: false } {
  if (!isPlainObject(value)) return { ok: false };
  const segment = requiredEnum(value, 'segment', SEGMENTS);
  if (segment.ok !== true) return { ok: false };
  const ageBand = requiredEnum(value, 'age_band', AGE_BANDS);
  if (ageBand.ok !== true) return { ok: false };
  const id = requiredString(value, 'id');
  if (id.ok !== true) return { ok: false };
  const homeGeo = requiredString(value, 'home_geo');
  if (homeGeo.ok !== true) return { ok: false };
  const accountAge = requiredInt(value, 'account_age_days');
  if (accountAge.ok !== true) return { ok: false };
  const lastActive = requiredInt(value, 'last_active_days');
  if (lastActive.ok !== true) return { ok: false };
  const avgMonthly = requiredInt(value, 'avg_monthly_out');
  if (avgMonthly.ok !== true) return { ok: false };
  return { ok: true, value };
}

/**
 * Validate a counterparty block. `first_seen` may be null but the key must
 * exist (Problem Statement §7.6, doc 01 §6).
 */
function validateCounterparty(
  value: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: 'MISSING_FIELD' | 'INVALID_FIELD' } {
  if (!isPlainObject(value)) return { ok: false, error: 'INVALID_FIELD' };
  const accountId = requiredString(value, 'account_id');
  if (accountId.ok !== true) {
    return {
      ok: false,
      error:
        !Object.prototype.hasOwnProperty.call(value, 'account_id') || value['account_id'] === null
          ? 'MISSING_FIELD'
          : 'INVALID_FIELD',
    };
  }
  const bank = requiredString(value, 'bank');
  if (bank.ok !== true) {
    return {
      ok: false,
      error:
        !Object.prototype.hasOwnProperty.call(value, 'bank') || value['bank'] === null
          ? 'MISSING_FIELD'
          : 'INVALID_FIELD',
    };
  }
  const name = requiredString(value, 'name');
  if (name.ok !== true) {
    return {
      ok: false,
      error:
        !Object.prototype.hasOwnProperty.call(value, 'name') || value['name'] === null
          ? 'MISSING_FIELD'
          : 'INVALID_FIELD',
    };
  }
  // The key itself must exist; its value may be null.
  if (!Object.prototype.hasOwnProperty.call(value, 'first_seen')) {
    return { ok: false, error: 'MISSING_FIELD' };
  }
  const firstSeen = value['first_seen'];
  if (firstSeen !== null && typeof firstSeen !== 'string') {
    return { ok: false, error: 'INVALID_FIELD' };
  }
  if (typeof firstSeen === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(firstSeen)) {
    return { ok: false, error: 'INVALID_FIELD' };
  }
  return { ok: true, value };
}

function validateBeneficiary(
  value: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false } {
  if (!isPlainObject(value)) return { ok: false };
  for (const field of ['account_id', 'bank', 'name']) {
    const res = requiredString(value, field);
    if (res.ok !== true) return { ok: false };
  }
  return { ok: true, value };
}

function validateMerchant(value: unknown): { ok: true; value: Record<string, unknown> } | { ok: false } {
  if (!isPlainObject(value)) return { ok: false };
  for (const field of ['id', 'category', 'country']) {
    const res = requiredString(value, field);
    if (res.ok !== true) return { ok: false };
  }
  return { ok: true, value };
}

/**
 * Validate a ruleset (doc 03 §1). Rulesets from the grader are always
 * well-formed, but we still check the shape so a malformed one cannot crash
 * the compiler.
 */
function validateRuleset(value: unknown): { ok: true; value: Record<string, unknown> } | { ok: false } {
  if (!isPlainObject(value)) return { ok: false };
  if (!isNonEmptyString(value['version'])) return { ok: false };
  const def = value['default'];
  if (!isPlainObject(def)) return { ok: false };
  if (!isNonEmptyString(def['decision'])) return { ok: false };
  if (!isNonEmptyString(def['reason'])) return { ok: false };
  const rules = value['rules'];
  if (!Array.isArray(rules)) return { ok: false };
  for (const rule of rules) {
    if (!isPlainObject(rule)) return { ok: false };
    if (!isNonEmptyString(rule['id'])) return { ok: false };
    if (!isWholeNumber(rule['priority'])) return { ok: false };
    if (typeof rule['enabled'] !== 'boolean') return { ok: false };
    if (typeof rule['text'] !== 'string') return { ok: false };
  }
  return { ok: true, value };
}

function validateConfig(value: unknown): { ok: true; value: Record<string, unknown> } | { ok: false } {
  if (!isPlainObject(value)) return { ok: false };
  for (const field of ['night_start', 'night_end']) {
    const res = requiredString(value, field);
    if (res.ok !== true) return { ok: false };
    if (parseTs(res.value) === null) return { ok: false };
  }
  const capacity = requiredInt(value, 'hold_capacity_per_hour');
  if (capacity.ok !== true) return { ok: false };
  const gap = requiredInt(value, 'gap_timeout_ms');
  if (gap.ok !== true) return { ok: false };
  const accounts = value['accounts'];
  if (!Array.isArray(accounts)) return { ok: false };
  for (const account of accounts) {
    if (!isPlainObject(account)) return { ok: false };
    const accountId = requiredString(account, 'account_id');
    if (accountId.ok !== true) return { ok: false };
    const customerId = requiredString(account, 'customer_id');
    if (customerId.ok !== true) return { ok: false };
    const balance = requiredInt(account, 'balance');
    if (balance.ok !== true) return { ok: false };
  }
  const rules = validateRuleset(value['rules']);
  if (rules.ok !== true) return { ok: false };
  return { ok: true, value };
}

/**
 * Validate the envelope + per-type fields.
 *
 * Returns a normalized event object; unknown extra fields are dropped except
 * for the fields we explicitly need (see `types.ts`).
 */
export function validateEvent(body: unknown): ValidationResult {
  if (!isPlainObject(body)) return fail('MALFORMED_JSON');

  const sessionId = requiredString(body, 'session_id');
  if (sessionId.ok !== true) {
    return Object.prototype.hasOwnProperty.call(body, 'session_id')
      ? fail('INVALID_FIELD')
      : fail('MISSING_FIELD');
  }

  const seq = requiredInt(body, 'seq');
  if (seq.ok !== true) {
    return Object.prototype.hasOwnProperty.call(body, 'seq')
      ? fail('INVALID_FIELD')
      : fail('MISSING_FIELD');
  }
  if (seq.value < 1) return fail('INVALID_FIELD');

  const rawType = body['type'];
  if (!Object.prototype.hasOwnProperty.call(body, 'type') || rawType === null) {
    return fail('MISSING_FIELD');
  }
  if (typeof rawType !== 'string') return fail('INVALID_FIELD');
  if (!(EVENT_TYPES as string[]).includes(rawType)) return fail('UNKNOWN_TYPE');
  const type = rawType as EventType;

  const ts = requiredString(body, 'ts');
  if (ts.ok !== true) {
    return Object.prototype.hasOwnProperty.call(body, 'ts') ? fail('INVALID_FIELD') : fail('MISSING_FIELD');
  }
  const tsEpoch = parseTs(ts.value);
  if (tsEpoch === null) return fail('INVALID_FIELD');

  // `received_at` is noise: it must be present but is never used for anything.
  if (!Object.prototype.hasOwnProperty.call(body, 'received_at') || body['received_at'] === null) {
    return fail('MISSING_FIELD');
  }

  const event: NightEvent = {
    session_id: sessionId.value,
    seq: seq.value,
    type,
    ts: ts.value,
    received_at: String(body['received_at']),
  };

  // Per-type fields.
  switch (type) {
    case 'SESSION_START': {
      if (!Object.prototype.hasOwnProperty.call(body, 'config') || body['config'] === null) {
        return fail('MISSING_FIELD');
      }
      const config = validateConfig(body['config']);
      if (config.ok !== true) return fail('INVALID_FIELD');
      event.config = config.value as never;
      break;
    }
    case 'RULES_UPDATE': {
      if (!Object.prototype.hasOwnProperty.call(body, 'rules') || body['rules'] === null) {
        return fail('MISSING_FIELD');
      }
      const rules = validateRuleset(body['rules']);
      if (rules.ok !== true) return fail('INVALID_FIELD');
      event.rules = rules.value as never;
      break;
    }
    case 'LOGIN': {
      const customer = validateCustomer(body['customer']);
      if (customer.ok !== true) return classifyBlockError(body, 'customer');
      event.customer = customer.value as never;
      const deviceId = requiredString(body, 'device_id');
      if (deviceId.ok !== true) return classifyBlockError(body, 'device_id');
      event.device_id = deviceId.value;
      const geo = requiredString(body, 'geo');
      if (geo.ok !== true) return classifyBlockError(body, 'geo');
      event.geo = geo.value;
      const success = requiredBool(body, 'success');
      if (success.ok !== true) return classifyBlockError(body, 'success');
      event.success = success.value;
      break;
    }
    case 'SIM_SWAP': {
      const customer = validateCustomer(body['customer']);
      if (customer.ok !== true) return classifyBlockError(body, 'customer');
      event.customer = customer.value as never;
      break;
    }
    case 'DEVICE_CHANGE': {
      const customer = validateCustomer(body['customer']);
      if (customer.ok !== true) return classifyBlockError(body, 'customer');
      event.customer = customer.value as never;
      const oldDevice = requiredString(body, 'old_device_id');
      if (oldDevice.ok !== true) return classifyBlockError(body, 'old_device_id');
      event.old_device_id = oldDevice.value;
      const newDevice = requiredString(body, 'new_device_id');
      if (newDevice.ok !== true) return classifyBlockError(body, 'new_device_id');
      event.new_device_id = newDevice.value;
      break;
    }
    case 'PASSWORD_RESET': {
      const customer = validateCustomer(body['customer']);
      if (customer.ok !== true) return classifyBlockError(body, 'customer');
      event.customer = customer.value as never;
      const deviceId = requiredString(body, 'device_id');
      if (deviceId.ok !== true) return classifyBlockError(body, 'device_id');
      event.device_id = deviceId.value;
      const method = requiredString(body, 'method');
      if (method.ok !== true) return classifyBlockError(body, 'method');
      event.method = method.value;
      break;
    }
    case 'BENEFICIARY_ADD': {
      const customer = validateCustomer(body['customer']);
      if (customer.ok !== true) return classifyBlockError(body, 'customer');
      event.customer = customer.value as never;
      const beneficiary = validateBeneficiary(body['beneficiary']);
      if (beneficiary.ok !== true) return classifyBlockError(body, 'beneficiary');
      event.beneficiary = beneficiary.value as never;
      break;
    }
    case 'TRANSFER': {
      const customer = validateCustomer(body['customer']);
      if (customer.ok !== true) return classifyBlockError(body, 'customer');
      event.customer = customer.value as never;
      const accountId = requiredString(body, 'account_id');
      if (accountId.ok !== true) return classifyBlockError(body, 'account_id');
      event.account_id = accountId.value;
      const amount = requiredInt(body, 'amount', { min: 1 });
      if (amount.ok !== true) return classifyBlockError(body, 'amount');
      event.amount = amount.value;
      const rail = requiredEnum(body, 'rail', RAILS);
      if (rail.ok !== true) return classifyBlockError(body, 'rail');
      event.rail = rail.value;
      const deviceId = requiredString(body, 'device_id');
      if (deviceId.ok !== true) return classifyBlockError(body, 'device_id');
      event.device_id = deviceId.value;
      const geo = requiredString(body, 'geo');
      if (geo.ok !== true) return classifyBlockError(body, 'geo');
      event.geo = geo.value;
      const counterparty = validateCounterparty(body['counterparty']);
      if (counterparty.ok !== true) return fail(counterparty.error);      event.counterparty = counterparty.value as never;
      if (Object.prototype.hasOwnProperty.call(body, 'memo')) {
        const memo = body['memo'];
        if (memo !== null && typeof memo !== 'string') return fail('INVALID_FIELD');
        event.memo = memo as string | null;
      }
      break;
    }
    case 'MFS_CASHOUT': {
      const customer = validateCustomer(body['customer']);
      if (customer.ok !== true) return classifyBlockError(body, 'customer');
      event.customer = customer.value as never;
      const accountId = requiredString(body, 'account_id');
      if (accountId.ok !== true) return classifyBlockError(body, 'account_id');
      event.account_id = accountId.value;
      const amount = requiredInt(body, 'amount', { min: 1 });
      if (amount.ok !== true) return classifyBlockError(body, 'amount');
      event.amount = amount.value;
      const agentId = requiredString(body, 'agent_id');
      if (agentId.ok !== true) return classifyBlockError(body, 'agent_id');
      event.agent_id = agentId.value;
      const geo = requiredString(body, 'geo');
      if (geo.ok !== true) return classifyBlockError(body, 'geo');
      event.geo = geo.value;
      if (Object.prototype.hasOwnProperty.call(body, 'memo')) {
        const memo = body['memo'];
        if (memo !== null && typeof memo !== 'string') return fail('INVALID_FIELD');
        event.memo = memo as string | null;
      }
      break;
    }
    case 'CARD_TXN': {
      const customer = validateCustomer(body['customer']);
      if (customer.ok !== true) return classifyBlockError(body, 'customer');
      event.customer = customer.value as never;
      const accountId = requiredString(body, 'account_id');
      if (accountId.ok !== true) return classifyBlockError(body, 'account_id');
      event.account_id = accountId.value;
      const amount = requiredInt(body, 'amount', { min: 1 });
      if (amount.ok !== true) return classifyBlockError(body, 'amount');
      event.amount = amount.value;
      const cardId = requiredString(body, 'card_id');
      if (cardId.ok !== true) return classifyBlockError(body, 'card_id');
      event.card_id = cardId.value;
      const merchant = validateMerchant(body['merchant']);
      if (merchant.ok !== true) return classifyBlockError(body, 'merchant');
      event.merchant = merchant.value as never;
      const entryMode = requiredEnum(body, 'entry_mode', ENTRY_MODES);
      if (entryMode.ok !== true) return classifyBlockError(body, 'entry_mode');
      event.entry_mode = entryMode.value;
      break;
    }
    case 'BILL_PAY': {
      const customer = validateCustomer(body['customer']);
      if (customer.ok !== true) return classifyBlockError(body, 'customer');
      event.customer = customer.value as never;
      const accountId = requiredString(body, 'account_id');
      if (accountId.ok !== true) return classifyBlockError(body, 'account_id');
      event.account_id = accountId.value;
      const amount = requiredInt(body, 'amount', { min: 1 });
      if (amount.ok !== true) return classifyBlockError(body, 'amount');
      event.amount = amount.value;
      const billerCategory = requiredString(body, 'biller_category');
      if (billerCategory.ok !== true) return classifyBlockError(body, 'biller_category');
      event.biller_category = billerCategory.value;
      break;
    }
    case 'SALARY_CREDIT': {
      const customer = validateCustomer(body['customer']);
      if (customer.ok !== true) return classifyBlockError(body, 'customer');
      event.customer = customer.value as never;
      const accountId = requiredString(body, 'account_id');
      if (accountId.ok !== true) return classifyBlockError(body, 'account_id');
      event.account_id = accountId.value;
      const amount = requiredInt(body, 'amount', { min: 1 });
      if (amount.ok !== true) return classifyBlockError(body, 'amount');
      event.amount = amount.value;
      const source = requiredString(body, 'source');
      if (source.ok !== true) return classifyBlockError(body, 'source');
      event.source = source.value;
      break;
    }
    case 'REMITTANCE_IN': {
      const customer = validateCustomer(body['customer']);
      if (customer.ok !== true) return classifyBlockError(body, 'customer');
      event.customer = customer.value as never;
      const accountId = requiredString(body, 'account_id');
      if (accountId.ok !== true) return classifyBlockError(body, 'account_id');
      event.account_id = accountId.value;
      const amount = requiredInt(body, 'amount', { min: 1 });
      if (amount.ok !== true) return classifyBlockError(body, 'amount');
      event.amount = amount.value;
      const sourceCountry = requiredString(body, 'source_country');
      if (sourceCountry.ok !== true) return classifyBlockError(body, 'source_country');
      event.source_country = sourceCountry.value;
      break;
    }
    case 'ANALYST_VERDICT': {
      const refSeq = requiredInt(body, 'ref_seq');
      if (refSeq.ok !== true) return classifyBlockError(body, 'ref_seq');
      event.ref_seq = refSeq.value;
      const verdict = requiredEnum(body, 'verdict', VERDICTS);
      if (verdict.ok !== true) return classifyBlockError(body, 'verdict');
      event.verdict = verdict.value;
      break;
    }
    case 'SESSION_END':
      break;
  }

  return { ok: true, event, tsEpoch };
}

/**
 * A required block/field that is absent (or null) is MISSING_FIELD; one that
 * is present but of the wrong type is INVALID_FIELD (doc 01 §6).
 */
function classifyBlockError(body: Record<string, unknown>, field: string): ValidationResult {
  if (!Object.prototype.hasOwnProperty.call(body, field) || body[field] === null) {
    return fail('MISSING_FIELD');
  }
  return fail('INVALID_FIELD');
}
