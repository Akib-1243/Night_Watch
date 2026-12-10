/**
 * Ledger (doc 01 §5, Problem Statement §10).
 *
 * Holds the bank state of one night: available balances, open holds, frozen
 * accounts, per-hour hold capacity and confirmed fraud payees.
 *
 * Money safety: every mutation of one event happens synchronously in
 * `applyEvent` (doc 02 §5) - there is no `await` between the funds check and
 * the debit.
 */

import type { NightEvent } from '../types.js';
import { dhakaHourKey } from '../util/time.js';

export interface Hold {
  seq: number;
  accountId: string;
  amount: number;
  /** Reserving account for an INTERNAL transfer, when the payee is at this bank. */
  creditAccountId: string | null;
  ts: number;
  resolved: boolean;
}

export class Ledger {
  /** account_id -> available balance (opening balance minus debits, holds, plus credits). */
  readonly balances = new Map<string, number>();
  /** Opening balance per account (config.accounts). */
  readonly openingBalances = new Map<string, number>();
  /** seq -> open hold. */
  readonly holds = new Map<number, Hold>();
  /** Frozen accounts (frozen for the rest of the night). */
  readonly frozen = new Set<string>();
  /** Dhaka hour bucket key -> number of final HOLDs used. */
  readonly hourCapacity = new Map<number, number>();
  /** Payee account ids confirmed as fraudsters by a FRAUD verdict. */
  readonly fraudPayees = new Set<string>();

  constructor(accounts: { account_id: string; balance: number }[]) {
    for (const account of accounts) {
      this.balances.set(account.account_id, account.balance);
      this.openingBalances.set(account.account_id, account.balance);
    }
  }

  balanceOf(accountId: string): number {
    return this.balances.get(accountId) ?? 0;
  }

  isFrozen(accountId: string): boolean {
    return this.frozen.has(accountId);
  }

  credit(accountId: string, amount: number): void {
    this.balances.set(accountId, this.balanceOf(accountId) + amount);
  }

  /** Reserve an amount for a HOLD. Lowers the available balance. */
  reserve(accountId: string, amount: number): void {
    this.balances.set(accountId, this.balanceOf(accountId) - amount);
  }

  /**
   * Capture a reservation into a final debit.
   *
   * The amount was already taken out of the available balance when the hold
   * was opened, so a capture only marks the hold as settled - it must not
   * debit the account a second time.
   */
  capture(accountId: string, amount: number): void {
    void accountId;
    void amount;
  }

  /** Release a reservation back to the sender. */
  release(accountId: string, amount: number): void {
    this.balances.set(accountId, this.balanceOf(accountId) + amount);
  }

  freeze(accountId: string): void {
    this.frozen.add(accountId);
  }

  /** Holds used in the Dhaka clock hour of `ts`. */
  usedCapacity(ts: number): number {
    return this.hourCapacity.get(dhakaHourKey(ts)) ?? 0;
  }

  /** Consume one unit of capacity for the Dhaka clock hour of `ts`. */
  consumeCapacity(ts: number): void {
    const key = dhakaHourKey(ts);
    this.hourCapacity.set(key, (this.hourCapacity.get(key) ?? 0) + 1);
  }

  /**
   * The account an INTERNAL transfer credits. Only INTERNAL transfers whose
   * counterparty is an A- account of this night credit another account.
   */
  internalCreditTarget(event: NightEvent): string | null {
    if (event.type !== 'TRANSFER') return null;
    if (event.rail !== 'INTERNAL') return null;
    const cp = event.counterparty;
    if (!cp) return null;
    if (!this.balances.has(cp.account_id)) return null;
    if (cp.account_id === event.account_id) return null;
    return cp.account_id;
  }
}
