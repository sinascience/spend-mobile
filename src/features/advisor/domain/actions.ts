// Changes the advisor proposes at the end of an answer. The app decides which run at once and which
// wait for Confirm (see `needsConfirm`). Anything that does not parse cleanly is refused as a whole:
// a half-read list is worse than none. No dependencies, so the same file serves the mobile app.
import type { Wallet } from '@/types';

export interface ImportRow {
  date: string;
  type: 'INCOME' | 'EXPENSE';
  amount: number;
  category: string;
  description: string;
}

export type WalletKind = 'BANK' | 'E_WALLET' | 'CASH' | 'INVESTMENT';

export interface TransactionFields extends ImportRow {
  wallet: string;
}
export interface WalletFields {
  name: string;
  type: WalletKind;
  balance: number;
}
export interface BudgetFields {
  name: string;
  limit: number;
  categories: string[];
}

export type Change =
  | ({ op: 'add'; kind: 'transaction' } & TransactionFields)
  | ({ op: 'add'; kind: 'wallet' } & WalletFields)
  | ({ op: 'add'; kind: 'budget' } & BudgetFields)
  | { op: 'edit'; kind: 'transaction'; ref: string; fields: Partial<TransactionFields> }
  | { op: 'edit'; kind: 'wallet'; ref: string; fields: Partial<WalletFields> }
  | { op: 'edit'; kind: 'budget'; ref: string; fields: Partial<BudgetFields> }
  | { op: 'delete'; kind: 'transaction' | 'wallet' | 'budget'; ref: string };

export type Proposal =
  | { kind: 'import'; wallet: string; rows: ImportRow[] }
  | { kind: 'move'; from: string; to: string }
  | { kind: 'changes'; changes: Change[] };

/**
 * The one place that says what waits for Confirm: deletes. Other changes run as soon as the answer
 * arrives. (Imports and wallet moves are separate proposals and always show their card.)
 */
export const waitsForConfirm = (change: Change) => change.op === 'delete';

export interface SplitReply {
  /** The answer without the block. */
  text: string;
  proposal: Proposal | null;
  /** An `advisor.action.*` translation key when a block was there but could not be used. */
  error: string | null;
}

/** ponytail: one answer holds at most this many rows (each saves in turn); ask again for the rest. */
export const MAX_ROWS = 100;

// Models sometimes use single quotes or wrap the block in a code fence: both are accepted.
const FENCE_OPEN = /(?:```\w*\s*)?/.source;
const FENCE_CLOSE = /(?:\s*```)?/.source;
const NAME = /["']([^"']+)["']/.source;
const IMPORT = new RegExp(`${FENCE_OPEN}<import\\s+wallet=${NAME}\\s*>([\\s\\S]*?)<\\/import>${FENCE_CLOSE}`, 'i');
const MOVE = new RegExp(`${FENCE_OPEN}<move\\s+from=${NAME}\\s+to=${NAME}\\s*(?:\\/>|>\\s*<\\/move>)${FENCE_CLOSE}`, 'i');
const CHANGES = new RegExp(`${FENCE_OPEN}<changes\\s*>([\\s\\S]*?)<\\/changes>${FENCE_CLOSE}`, 'i');
const opening = (tag: string) => new RegExp(`${FENCE_OPEN}<${tag}\\b[\\s\\S]*$`, 'i');

function isRealDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

const isAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const TX_TYPES = ['INCOME', 'EXPENSE'];
const WALLET_TYPES = ['BANK', 'E_WALLET', 'CASH', 'INVESTMENT'];

function parseRow(line: string): ImportRow | null {
  const [date, type, amount, category, ...rest] = line.split('|').map((field) => field.trim());
  const description = rest.join(' | ').trim();
  if (!isRealDate(date) || !TX_TYPES.includes(type)) return null;
  if (!/^\d+$/.test(amount ?? '') || !isAmount(Number(amount)) || !category) return null;
  return { date, type: type as ImportRow['type'], amount: Number(amount), category, description: description || category };
}

/** Checks each given field; `whole` also requires every field. Returns the cleaned fields or null. */
const CHECKS: Record<'transaction' | 'wallet' | 'budget', Record<string, (value: any) => boolean>> = {
  transaction: {
    date: isRealDate,
    type: (v) => TX_TYPES.includes(v),
    amount: isAmount,
    category: isText,
    description: (v) => typeof v === 'string',
    wallet: isText,
  },
  wallet: {
    name: isText,
    type: (v) => WALLET_TYPES.includes(v),
    balance: (v) => typeof v === 'number' && Number.isSafeInteger(v),
  },
  budget: {
    name: isText,
    limit: isAmount,
    categories: (v) => Array.isArray(v) && v.length > 0 && v.every(isText),
  },
};

function fieldsOf(kind: keyof typeof CHECKS, source: Record<string, unknown>, whole: boolean) {
  const checks = CHECKS[kind];
  const fields: Record<string, unknown> = {};
  for (const [name, check] of Object.entries(checks)) {
    if (!(name in source)) {
      // A description may be left out; it falls back to the category.
      if (whole && !(kind === 'transaction' && name === 'description')) return null;
      continue;
    }
    if (!check(source[name])) return null;
    fields[name] = typeof source[name] === 'string' ? (source[name] as string).trim() : source[name];
  }
  return fields;
}

const KIND_OF_REF: Record<string, 'transaction' | 'wallet' | 'budget'> = { t: 'transaction', w: 'wallet', b: 'budget' };

function parseChange(line: string): Change | null {
  let raw: any;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  if (raw.op === 'add') {
    const kind = raw.kind;
    if (!(kind in CHECKS)) return null;
    const fields = fieldsOf(kind, raw, true);
    if (!fields) return null;
    if (kind === 'transaction' && !fields.description) fields.description = fields.category;
    return { op: 'add', kind, ...fields } as Change;
  }
  if (raw.op !== 'edit' && raw.op !== 'delete') return null;
  const kind = typeof raw.ref === 'string' ? KIND_OF_REF[raw.ref[0]] : undefined;
  if (!kind || !/^[twb][0-9a-z]{4,}$/.test(raw.ref)) return null;
  // Models copy "kind" from the add lines; fine as long as it agrees with the ref.
  if ('kind' in raw && raw.kind !== kind) return null;
  if (raw.op === 'delete') return { op: 'delete', kind, ref: raw.ref };
  const { op: _op, ref: _ref, kind: _kind, ...rest } = raw;
  const fields = fieldsOf(kind, rest, false);
  // Unknown fields are refused rather than ignored: they mean the model misunderstood.
  if (!fields || Object.keys(fields).length === 0 || Object.keys(rest).length !== Object.keys(fields).length) return null;
  return { op: 'edit', kind, ref: raw.ref, fields } as Change;
}

const linesOf = (body: string) => body.split('\n').map((line) => line.trim()).filter(Boolean);

export function splitReply(reply: string): SplitReply {
  const matches = { import: IMPORT.exec(reply), move: MOVE.exec(reply), changes: CHANGES.exec(reply) };
  const text = reply.replace(IMPORT, '').replace(MOVE, '').replace(CHANGES, '').trim();
  const refused = (error: string, rest = text) => ({ text: rest, proposal: null, error });

  // An opening tag without its end means the answer was cut off.
  for (const tag of ['import', 'move', 'changes'] as const) {
    if (!matches[tag] && new RegExp(`<${tag}\\b`, 'i').test(reply)) {
      return refused(tag === 'move' ? 'advisor.action.invalid' : 'advisor.action.truncated', text.replace(opening(tag), '').trim());
    }
  }
  if (Object.values(matches).filter(Boolean).length > 1) return refused('advisor.action.invalid');

  if (matches.move) {
    const [from, to] = [matches.move[1].trim(), matches.move[2].trim()];
    if (from.toLowerCase() === to.toLowerCase()) return refused('advisor.action.invalid');
    return { text, proposal: { kind: 'move', from, to }, error: null };
  }

  if (matches.import) {
    const rows = linesOf(matches.import[2]).map(parseRow);
    if (rows.length === 0 || rows.length > MAX_ROWS || rows.some((row) => row === null)) return refused('advisor.action.invalid');
    return { text, proposal: { kind: 'import', wallet: matches.import[1].trim(), rows: rows as ImportRow[] }, error: null };
  }

  if (matches.changes) {
    const changes = linesOf(matches.changes[1]).map(parseChange);
    if (changes.length === 0 || changes.length > MAX_ROWS || changes.some((change) => change === null)) {
      return refused('advisor.action.invalid');
    }
    return { text, proposal: { kind: 'changes', changes: changes as Change[] }, error: null };
  }

  return { text, proposal: null, error: null };
}

/** The one wallet with this name (case and spaces ignored); null when none or several match. */
export function resolveWallet(name: string, wallets: Wallet[]): Wallet | null {
  const key = name.trim().toLowerCase();
  const found = wallets.filter((wallet) => wallet.name.trim().toLowerCase() === key);
  return found.length === 1 ? found[0] : null;
}

/** How much a row changes its wallet's balance. */
export const balanceImpact = (row: { type: string; amount: number }) =>
  row.type === 'INCOME' ? row.amount : row.type === 'EXPENSE' ? -row.amount : 0;
