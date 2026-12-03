// Words for what a change did, or will do. Changes that run without a card are only ever seen here,
// so each one names the record and shows old and new values.
import type { Change } from './actions';
import type { RefMap } from './context';

type Translate = (key: any, params?: Record<string, string>) => string;
export interface Words {
  t: Translate;
  money: (amount: number) => string;
}

const MONEY = new Set(['amount', 'balance', 'limit']);

/** The record a ref points at, as the user knows it. */
export function recordLabel(change: Extract<Change, { ref: string }>, refs: RefMap, { t, money }: Words) {
  const record = refs.get(change.ref)?.record;
  if (!record) return change.ref;
  if (change.kind === 'transaction') {
    return t('advisor.change.transaction', {
      description: record.description || record.category,
      date: record.date,
      amount: money(record.amount),
    });
  }
  return t(`advisor.change.${change.kind}`, { name: change.kind === 'budget' ? record.category : record.name });
}

/** What the record held before, per field name used in a change. */
function oldValue(kind: Change['kind'], field: string, record: any): unknown {
  if (kind === 'transaction' && field === 'wallet') return record.wallet_name;
  if (kind === 'budget' && field === 'name') return record.category;
  if (kind === 'budget' && field === 'limit') return record.target_amount;
  if (kind === 'budget' && field === 'categories') return undefined;
  return record[field];
}

export function describeChange(change: Change, refs: RefMap, words: Words): string {
  const { t, money } = words;
  const show = (field: string, value: unknown) =>
    value === undefined || value === null || value === ''
      ? '-'
      : MONEY.has(field)
        ? money(Number(value))
        : Array.isArray(value)
          ? value.join(', ')
          : String(value);

  if (change.op === 'add') {
    if (change.kind === 'transaction') {
      return t('advisor.change.addTransaction', {
        description: change.description,
        date: change.date,
        amount: `${change.type === 'INCOME' ? '+' : '-'}${money(change.amount)}`,
        category: change.category,
        wallet: change.wallet,
      });
    }
    if (change.kind === 'wallet') {
      return t('advisor.change.addWallet', { name: change.name, type: change.type, balance: money(change.balance) });
    }
    return t('advisor.change.addBudget', { name: change.name, limit: money(change.limit), categories: change.categories.join(', ') });
  }

  const what = recordLabel(change, refs, words);
  if (change.op === 'delete') return t('advisor.change.deleted', { what });
  const record = refs.get(change.ref)?.record ?? {};
  const diff = Object.entries(change.fields)
    .map(([field, value]) => {
      const before = oldValue(change.kind, field, record);
      return before === undefined
        ? `${t(`advisor.field.${field}`)}: ${show(field, value)}`
        : `${t(`advisor.field.${field}`)} ${show(field, before)} → ${show(field, value)}`;
    })
    .join('; ');
  return t('advisor.change.edited', { what, diff });
}

/**
 * The note saved in the chat after changes ran: each done change, then what failed and why, and how
 * many were not tried.
 */
export function receipt(
  changes: Change[],
  done: number,
  refs: RefMap,
  words: Words,
  failure?: string,
): string {
  const lines = changes.slice(0, done).map((change) => `✓ ${describeChange(change, refs, words)}`);
  if (failure !== undefined && done < changes.length) {
    lines.push(`✗ ${describeChange(changes[done], refs, words)} — ${words.t('advisor.change.notDone', { reason: failure })}`);
    const left = changes.length - done - 1;
    if (left > 0) lines.push(words.t('advisor.change.notTried', { count: String(left) }));
  }
  return lines.join('\n');
}
