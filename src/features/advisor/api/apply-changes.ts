// Runs the advisor's create, edit and delete changes through the app's own functions, one at a time,
// so balances, budgets and goals move exactly as when a member does it by hand.
import { createBudget, deleteBudget, updateBudget } from '@/features/budgets/api/budgets';
import { fetchCategories } from '@/features/categories/api/categories';
import {
  createTransaction,
  deleteTransaction,
  updateTransaction,
} from '@/features/transactions/api/transactions';
import { createWallet, deleteWallet, fetchWallets, updateWallet } from '@/features/wallets/api/wallets';
import type { Budget, Transaction, Wallet } from '@/types';

import { resolveWallet, type Change } from '../domain/actions';
import type { Period, RefMap } from '../domain/context';
import { PartialApplyError } from './apply-proposal';

/** A message key with its values: thrown so the receipt can say why a change was not made. */
export class ChangeError extends Error {
  params: Record<string, string>;
  constructor(key: string, params: Record<string, string> = {}) {
    super(key);
    this.params = params;
  }
}

async function walletId(name: string) {
  // Read fresh each time, so a wallet added earlier in the same answer can be used.
  const wallet = resolveWallet(name, await fetchWallets());
  if (!wallet) throw new ChangeError('advisor.action.unknownWallet', { name });
  return wallet.id;
}

async function categoryIds(names: string[]) {
  const all = await fetchCategories();
  return names.map((name) => {
    const found = all.find((c) => c.name.toLowerCase() === name.trim().toLowerCase());
    if (!found) throw new ChangeError('advisor.action.unknownCategory', { name });
    return found.id;
  });
}

function recordOf(refs: RefMap, change: Extract<Change, { ref: string }>) {
  const entry = refs.get(change.ref);
  if (!entry || entry.kind !== change.kind) {
    throw new ChangeError('advisor.action.unknownRef', { ref: change.ref });
  }
  return entry.record;
}

async function runOne(change: Change, refs: RefMap, period: Period): Promise<void> {
  if (change.op === 'add') {
    if (change.kind === 'transaction') {
      const { wallet, kind: _kind, op: _op, ...row } = change;
      await createTransaction({ ...row, wallet_id: await walletId(wallet), goal_id: null });
    } else if (change.kind === 'wallet') {
      await createWallet({ name: change.name, type: change.type, balance: change.balance, account_number: null });
    } else {
      await createBudget({
        category: change.name,
        target_amount: change.limit,
        category_ids: await categoryIds(change.categories),
        period: period.label,
      });
    }
    return;
  }

  const record = recordOf(refs, change);
  if (change.op === 'delete') {
    if (change.kind === 'transaction') await deleteTransaction(record.id);
    else if (change.kind === 'wallet') await deleteWallet(record.id);
    else await deleteBudget(record.id);
    return;
  }

  // The app's edit functions take the whole record, so unchanged fields come from what was read.
  if (change.kind === 'transaction') {
    const tx = record as Transaction;
    const { wallet, ...fields } = change.fields;
    await updateTransaction(tx.id, {
      type: tx.type as 'INCOME' | 'EXPENSE',
      amount: tx.amount,
      category: tx.category,
      description: tx.description,
      date: tx.date,
      goal_id: tx.goal_id,
      ...fields,
      wallet_id: wallet ? await walletId(wallet) : tx.wallet_id,
    });
  } else if (change.kind === 'wallet') {
    const wallet = record as Wallet;
    await updateWallet(wallet.id, {
      name: change.fields.name ?? wallet.name,
      type: change.fields.type ?? wallet.type,
      account_number: wallet.account_number,
      // Left out unless asked, so a stale read never overwrites newer money.
      ...(change.fields.balance === undefined ? {} : { balance: change.fields.balance }),
    });
  } else {
    const budget = record as Budget;
    const { name, limit, categories } = change.fields;
    await updateBudget(budget.id, {
      category: name ?? budget.category,
      target_amount: limit ?? budget.target_amount,
      category_ids: categories ? await categoryIds(categories) : budget.category_ids,
    });
  }
}

/** Runs the changes in order and stops at the first failure (`PartialApplyError` says where). */
export async function runChanges(changes: Change[], refs: RefMap, period: Period): Promise<number> {
  for (const [done, change] of changes.entries()) {
    try {
      await runOne(change, refs, period);
    } catch (err) {
      throw new PartialApplyError(done, changes.length, err);
    }
  }
  return changes.length;
}
