import { ActivityIndicator, View } from 'react-native';

import { ErrorText } from '@/components/field';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useCategories } from '@/features/categories/api/categories';
import { useTransactions } from '@/features/transactions/api/transactions';
import { useWallets } from '@/features/wallets/api/wallets';
import { useI18n } from '@/i18n';
import type { TranslationKey } from '@/i18n/dictionaries';
import { cn } from '@/lib/utils';
import type { Transaction } from '@/types';

import { movableTransactions } from '../api/apply-proposal';
import {
  balanceImpact,
  resolveWallet,
  type Change,
  type ImportRow,
  type Proposal,
} from '../domain/actions';
import type { RefMap } from '../domain/context';
import { describeChange, recordLabel } from '../domain/receipt';

export type Resolved =
  | { kind: 'import'; walletId: string; walletName: string; rows: ImportRow[] }
  | { kind: 'move'; toWalletId: string; from: string; to: string; transactions: Transaction[] }
  | { kind: 'changes'; changes: Change[] };

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** The change the advisor proposed, with what it does to each balance. Nothing is saved before Confirm. */
export function ProposalCard({
  proposal,
  refs,
  error,
  applyError,
  applying,
  onConfirm,
  onDismiss,
}: {
  proposal: Proposal | null;
  refs?: RefMap;
  error: string | null;
  applyError: string | null;
  applying: boolean;
  onConfirm: (resolved: Resolved) => void;
  onDismiss: () => void;
}) {
  const { t, formatCurrency } = useI18n();
  const wallets = useWallets();
  const transactions = useTransactions();
  const categories = useCategories();

  const shell = (body: React.ReactNode, confirm?: Resolved) => (
    <View className="bg-card border-border gap-3 self-stretch rounded-3xl border p-4">
      <Text className="font-semibold">{t('advisor.action.title')}</Text>
      {body}
      <ErrorText>{applyError}</ErrorText>
      <View className="flex-row justify-end gap-2">
        <Button variant="outline" disabled={applying} onPress={onDismiss}>
          <Text>{t('advisor.action.dismiss')}</Text>
        </Button>
        {confirm && (
          <Button disabled={applying} onPress={() => onConfirm(confirm)}>
            <Text>{applying ? t('advisor.action.applying') : t('advisor.action.confirm')}</Text>
          </Button>
        )}
      </View>
    </View>
  );
  const problem = (key: TranslationKey, params?: Record<string, string>) =>
    shell(<Text className="text-destructive text-sm">{t(key, params)}</Text>);
  const balanceLine = (name: string, before: number, after: number) => (
    <Text key={name} className="text-sm">
      <Text className="text-sm font-medium">{name}</Text>
      {`  ${formatCurrency(before)} → ${formatCurrency(after)}`}
    </Text>
  );
  const note = (text: string, warn = false) => (
    <Text className={cn('text-xs', warn ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>
      {text}
    </Text>
  );

  if (error || !proposal) return problem((error ?? 'advisor.action.invalid') as TranslationKey);

  if (proposal.kind === 'changes') {
    const words = { t, money: formatCurrency };
    const known = refs ?? new Map();
    return shell(
      <>
        <Text className="text-sm">
          {t('advisor.action.deleteSummary', { count: String(proposal.changes.length) })}
        </Text>
        {proposal.changes.map((change, i) => (
          <Text key={i} className="text-sm">
            {`• ${change.op === 'delete' ? recordLabel(change, known, words) : describeChange(change, known, words)}`}
          </Text>
        ))}
        {note(t('advisor.action.deleteNote'))}
      </>,
      { kind: 'changes', changes: proposal.changes },
    );
  }

  const needsTransactions = proposal.kind === 'move';
  if (wallets.isError || (needsTransactions && transactions.isError)) return problem('common.loadFailed');
  if (!wallets.data || (needsTransactions && !transactions.data)) {
    return shell(<ActivityIndicator className="text-muted-foreground self-start" />);
  }
  const missing = (name: string) => problem('advisor.action.unknownWallet', { name });

  if (proposal.kind === 'import') {
    const wallet = resolveWallet(proposal.wallet, wallets.data);
    if (!wallet) return missing(proposal.wallet);
    const change = sum(proposal.rows.map(balanceImpact));
    // Budgets only count categories that exist, so a new name is pointed out before saving.
    const known = new Set((categories.data ?? []).map((category) => category.name));
    const unknown = categories.data
      ? [...new Set(proposal.rows.map((row) => row.category))].filter((name) => !known.has(name))
      : [];
    return shell(
      <>
        <Text className="text-sm">
          {t('advisor.action.importSummary', { count: String(proposal.rows.length), wallet: wallet.name })}
        </Text>
        <View className="border-border rounded-2xl border">
          {proposal.rows.map((row, i) => (
            <View
              key={i}
              className={cn('flex-row items-center gap-3 px-3 py-2', i > 0 && 'border-border border-t')}>
              <View className="flex-1">
                <Text className="text-sm" numberOfLines={1}>
                  {row.description}
                </Text>
                <Text className="text-muted-foreground text-xs">{`${row.date} · ${row.category}`}</Text>
              </View>
              <Text
                className={cn(
                  'text-sm font-medium',
                  row.type === 'INCOME' ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive',
                )}>
                {`${row.type === 'INCOME' ? '+' : '-'}${formatCurrency(row.amount)}`}
              </Text>
            </View>
          ))}
        </View>
        {balanceLine(wallet.name, wallet.balance, wallet.balance + change)}
        {note(t('advisor.action.balanceNote'))}
        {unknown.length > 0 && note(t('advisor.action.unknownCategories', { list: unknown.join(', ') }), true)}
      </>,
      { kind: 'import', walletId: wallet.id, walletName: wallet.name, rows: proposal.rows },
    );
  }

  const from = resolveWallet(proposal.from, wallets.data);
  const to = resolveWallet(proposal.to, wallets.data);
  if (!from) return missing(proposal.from);
  if (!to) return missing(proposal.to);
  if (from.id === to.id) return problem('advisor.action.invalid');
  const moving = movableTransactions(transactions.data ?? [], from.id);
  if (moving.length === 0) return problem('advisor.action.nothingToMove', { name: from.name });
  const change = sum(moving.map(balanceImpact));
  return shell(
    <>
      <Text className="text-sm">
        {t('advisor.action.moveSummary', { count: String(moving.length), from: from.name, to: to.name })}
      </Text>
      {balanceLine(from.name, from.balance, from.balance - change)}
      {balanceLine(to.name, to.balance, to.balance + change)}
      {note(t('advisor.action.moveNote'))}
    </>,
    { kind: 'move', toWalletId: to.id, from: from.name, to: to.name, transactions: moving },
  );
}
