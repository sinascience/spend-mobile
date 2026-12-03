// Runs a change the user confirmed, through the same functions the rest of the app uses,
// so balances, budgets and goals move exactly as if it had been entered by hand.
import { createTransaction, updateTransaction } from '@/features/transactions/api/transactions';
import type { Transaction } from '@/types';

import type { ImportRow } from '../domain/actions';

/** Thrown when only part of the work was done: the first `done` items are saved. */
export class PartialApplyError extends Error {
  done: number;
  total: number;
  /** Why the next item failed. */
  reason: unknown;
  constructor(done: number, total: number, reason: unknown) {
    super(reason instanceof Error ? reason.message : 'advisor.action.failed');
    this.done = done;
    this.total = total;
    this.reason = reason;
  }
}

// One at a time: every row adjusts the same wallet balance, which retries on conflicting writes.
async function each<T>(items: T[], run: (item: T) => Promise<unknown>): Promise<number> {
  let done = 0;
  for (const item of items) {
    try {
      await run(item);
    } catch (err) {
      throw new PartialApplyError(done, items.length, err);
    }
    done += 1;
  }
  return done;
}

export const importTransactions = (walletId: string, rows: ImportRow[]) =>
  each(rows, (row) => createTransaction({ ...row, wallet_id: walletId, goal_id: null }));

/** Income and expenses only: a transfer also names a second wallet, which this does not touch. */
export const movableTransactions = (all: Transaction[], walletId: string) =>
  all.filter((tx) => tx.wallet_id === walletId && (tx.type === 'INCOME' || tx.type === 'EXPENSE'));

export const moveTransactions = (transactions: Transaction[], toWalletId: string) =>
  each(transactions, (tx) =>
    updateTransaction(tx.id, {
      type: tx.type as 'INCOME' | 'EXPENSE',
      amount: tx.amount,
      category: tx.category,
      description: tx.description,
      date: tx.date,
      wallet_id: toWalletId,
      goal_id: tx.goal_id,
    }),
  );
