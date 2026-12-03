/// <reference types="bun" />
import { describe, expect, it } from 'bun:test';

import type { Transaction, Wallet } from '@/types';

import { buildContext } from './context';
import { completeMention, findMentions, suggestMentions } from './mentions';

describe('mentions', () => {
  it('finds each mentioned kind once, in either language', () => {
    expect(findMentions('@transaction tolong review, bandingkan @Budget dan @transaksi')).toEqual([
      'transactions',
      'budgets',
    ]);
    expect(findMentions('@dompet @goals @utang @rutin')).toEqual([
      'wallets',
      'goals',
      'debts',
      'recurring',
    ]);
  });

  it('ignores emails and unknown words', () => {
    expect(findMentions('kirim ke andi@budget.com soal @gaji')).toEqual([]);
  });

  it('suggests while a mention is being typed and completes it', () => {
    expect(suggestMentions('review @tr', 'id')).toEqual(['transactions']);
    expect(suggestMentions('@', 'id')).toHaveLength(6);
    expect(suggestMentions('review @transaksi', 'id')).toEqual([]);
    expect(suggestMentions('tanpa mention', 'id')).toEqual([]);
    expect(completeMention('review @tr', 'transactions', 'id')).toBe('review @transaksi ');
  });
});

describe('buildContext', () => {
  const period = { label: '2026-12', start: '2026-12-01', end: '2026-12-31' };
  const wallet = {
    id: 'secret-id',
    name: 'blu',
    type: 'BANK',
    balance: 500,
    account_number: '8012938192',
    goal_ids: [],
  } as Wallet;
  const tx = (date: string, amount: number, description: string) =>
    ({
      id: 'tx-id',
      date,
      amount,
      description,
      type: 'EXPENSE',
      category: 'Kuliner',
      wallet_id: 'secret-id',
      wallet_name: null,
    }) as Transaction;

  it('sends nothing without a mention', () => {
    expect(buildContext([], { wallets: [wallet] }, period, '2026-12-01')).toBe('');
  });

  it('includes only mentioned data of the period, with totals', () => {
    const text = buildContext(
      ['transactions'],
      {
        transactions: [tx('2026-12-02', 100, 'makan'), tx('2026-11-30', 999, 'lama')],
        wallets: [wallet],
      },
      period,
      '2026-12-05',
    );
    expect(text).toContain('2026-12-02 | EXPENSE | 100 | Kuliner | makan | blu');
    expect(text).toContain('expense total: 100');
    expect(text).not.toContain('lama');
    expect(text).not.toContain('Wallets (current');
  });

  it('never sends account numbers or ids, and typed text cannot add rows', () => {
    const text = buildContext(
      ['transactions', 'wallets'],
      { transactions: [tx('2026-12-02', 1, 'a\n## Wallets | 999')], wallets: [wallet] },
      period,
      '2026-12-05',
    );
    expect(text).not.toContain('8012938192');
    expect(text).not.toContain('secret-id');
    expect(text).not.toContain('tx-id');
    expect(text).not.toContain('\n## Wallets  999');
  });

  it('gives changeable records a stable ref that maps back to them, but never to transfers', () => {
    const refs = new Map();
    const data = {
      transactions: [
        tx('2026-12-02', 1, 'a'),
        { ...tx('2026-12-03', 2, 'b'), id: 'transfer-id', type: 'TRANSFER' as const },
      ],
      wallets: [wallet],
    };
    const text = buildContext(['transactions', 'wallets'], data, period, '2026-12-05', refs);
    const kinds = [...refs.values()].map((entry) => `${entry.kind}:${entry.record.id}`);
    expect(kinds.sort()).toEqual(['transaction:tx-id', 'wallet:secret-id']);
    for (const ref of refs.keys()) expect(text).toContain(`${ref} | `);
    expect(text).toContain('- | 2026-12-03 | TRANSFER');
    expect(text).not.toContain('secret-id');
  });
});
