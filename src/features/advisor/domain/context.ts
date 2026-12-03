// Turns the mentioned records into the text sent to the AI. Only what is listed here leaves the app:
// no ids, no account numbers, no debt notes. Records the advisor may change get a short ref instead
// (a hash of the id), which only this app can turn back into the record.
import type { Budget, Debt, Goal, RecurringRule, Transaction, Wallet } from '@/types';

import type { MentionKind } from './mentions';

/** The server refuses more than this. Longer data is reported to the user, never cut silently. */
export const MAX_CONTEXT = 120_000;

export interface ContextData {
  transactions?: Transaction[];
  budgets?: Budget[];
  wallets?: Wallet[];
  goals?: Goal[];
  debts?: Debt[];
  recurring?: RecurringRule[];
}

export interface Period {
  label: string; // YYYY-MM
  start: string;
  end: string;
}

/** One record per line; text typed by the user cannot add lines or columns. */
const line = (...fields: (string | number)[]) =>
  fields.map((field) => String(field).replace(/[\r\n|]+/g, ' ').trim()).join(' | ');

const section = (title: string, header: string, rows: string[]) =>
  [`## ${title}`, ...(rows.length ? [header, ...rows] : ['(no records)'])].join('\n');

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

export type RefKind = 'transaction' | 'wallet' | 'budget';
export type RefMap = Map<string, { kind: RefKind; record: any }>;

/** FNV-1a: the same id always gives the same ref, and a ref does not reveal the id. */
function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36).padStart(7, '0');
}

/** A short, stable ref like "t4kq9"; longer only if two records of the list would clash. */
function addRef(refs: RefMap | undefined, kind: RefKind, record: { id: string }): string {
  if (!refs) return '-';
  const full = kind[0] + hash(`${kind}:${record.id}`);
  for (let size = 5; size <= full.length; size++) {
    const ref = full.slice(0, size);
    const taken = refs.get(ref);
    if (!taken || taken.record.id === record.id) {
      refs.set(ref, { kind, record });
      return ref;
    }
  }
  return '-';
}

function transactionSection(all: Transaction[], period: Period, wallets: Wallet[], refs?: RefMap) {
  const list = all.filter((tx) => tx.date >= period.start && tx.date <= period.end);
  const of = (type: Transaction['type']) =>
    sum(list.filter((tx) => tx.type === type).map((tx) => tx.amount));
  const byCategory = new Map<string, number>();
  for (const tx of list.filter((t) => t.type === 'EXPENSE')) {
    byCategory.set(tx.category, (byCategory.get(tx.category) ?? 0) + tx.amount);
  }
  // Totals are worked out here, so the model does not have to add up the rows itself.
  const totals = [
    `income total: ${of('INCOME')}`,
    `expense total: ${of('EXPENSE')}`,
    ...[...byCategory]
      .sort((a, b) => b[1] - a[1])
      .map(([name, amount]) => `expense in ${line(name)}: ${amount}`),
  ].join('\n');
  const walletName = (tx: Transaction) =>
    tx.wallet_name ?? wallets.find((w) => w.id === tx.wallet_id)?.name ?? '-';
  return `${section(
    `Transactions, ${period.start} to ${period.end} (${list.length})`,
    'ref | date | type | amount | category | description | wallet',
    list.map((tx) =>
      line(
        // A transfer moves two wallets; the advisor cannot edit or delete it.
        tx.type === 'TRANSFER' ? '-' : addRef(refs, 'transaction', tx),
        tx.date,
        tx.type,
        tx.amount,
        tx.category,
        tx.description,
        walletName(tx),
      ),
    ),
  )}\n${totals}`;
}

/** Opens every data block, so dates without a year can be placed. */
export const todayLine = (today: string) => `Today: ${today}. Currency: IDR.`;

export function buildContext(
  kinds: MentionKind[],
  data: ContextData,
  period: Period,
  today: string,
  /** Filled with the ref of every record that may be changed. */
  refs?: RefMap,
): string {
  if (kinds.length === 0) return '';
  const builders: Record<MentionKind, () => string> = {
    transactions: () =>
      transactionSection(data.transactions ?? [], period, data.wallets ?? [], refs),
    budgets: () =>
      section(
        `Budgets of month ${period.label} (${period.start} to ${period.end})`,
        'ref | name | limit | spent | left',
        (data.budgets ?? []).map((b) =>
          line(
            addRef(refs, 'budget', b),
            b.category,
            b.target_amount,
            b.spent_amount,
            b.target_amount - b.spent_amount,
          ),
        ),
      ),
    wallets: () =>
      section(
        'Wallets (current balances)',
        'ref | name | type | balance',
        (data.wallets ?? []).map((w) => line(addRef(refs, 'wallet', w), w.name, w.type, w.balance)),
      ),
    goals: () =>
      section(
        'Savings goals',
        'name | target | saved | deadline',
        (data.goals ?? []).map((g) =>
          line(g.name, g.target_amount, g.current_amount, g.deadline ?? '-'),
        ),
      ),
    debts: () =>
      section(
        'Debts (PAYABLE: the user owes; RECEIVABLE: the user is owed)',
        'party | type | total | remaining | due | status',
        (data.debts ?? []).map((d) =>
          line(d.person_name, d.type, d.amount, d.remaining_amount, d.due_date, d.status),
        ),
      ),
    recurring: () =>
      section(
        'Active recurring schedules',
        'name | type | amount | interval | next date | category',
        (data.recurring ?? [])
          .filter((r) => !r.is_paused)
          .map((r) => line(r.name, r.type, r.amount, r.interval, r.next_due_date, r.category)),
      ),
  };
  return [todayLine(today), ...kinds.map((kind) => builders[kind]())].join('\n\n');
}
