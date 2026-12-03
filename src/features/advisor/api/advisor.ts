import { useQuery, type QueryClient } from '@tanstack/react-query';

import { fetchBudgets } from '@/features/budgets/api/budgets';
import { fetchDebts } from '@/features/debts/api/debts';
import { fetchGoals } from '@/features/goals/api/goals';
import { fetchRules } from '@/features/recurring/api/recurring';
import { fetchTransactions } from '@/features/transactions/api/transactions';
import { fetchWallets } from '@/features/wallets/api/wallets';
import { callFunction } from '@/lib/edge-function';
import { fail } from '@/lib/errors';
import { supabase } from '@/lib/supabase';

import { splitMarker } from '../domain/attachment';
import type { ContextData, Period } from '../domain/context';
import type { MentionKind } from '../domain/mentions';
import type { SessionChoice } from './chat-session';

export interface Message {
  id: string;
  role: 'user' | 'model';
  text: string;
}

/** The newest chat session, shared with the web app. */
async function latestSessionId(): Promise<string | null> {
  const { data, error } = await supabase
    .from('ai_advisor_sessions')
    .select('id')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) fail(error);
  return data?.id ?? null;
}

export async function fetchMessages(choice?: SessionChoice): Promise<Message[]> {
  const session = choice === undefined ? await latestSessionId() : choice;
  if (!session) return [];
  const { data, error } = await supabase
    .from('ai_advisor_messages')
    .select('id, role, text')
    .eq('session_id', session)
    .order('created_at', { ascending: true });
  if (error) fail(error);
  return data ?? [];
}

export function useMessages(choice: SessionChoice) {
  return useQuery({
    queryKey: ['advisor', 'messages', choice === undefined ? 'latest' : (choice ?? 'new')],
    queryFn: () => fetchMessages(choice),
  });
}

export interface ChatSession {
  id: string;
  createdAt: string;
  /** The first question; empty for a chat without one. */
  title: string;
  messages: number;
}

/** Past chats, newest first. */
export async function fetchSessions(): Promise<ChatSession[]> {
  const sessions = await supabase
    .from('ai_advisor_sessions')
    .select('id, created_at')
    .order('created_at', { ascending: false });
  if (sessions.error) fail(sessions.error);
  const ids = (sessions.data ?? []).map((s) => s.id);
  if (ids.length === 0) return [];

  const messages = await supabase
    .from('ai_advisor_messages')
    .select('session_id, role, text')
    .in('session_id', ids)
    .order('created_at', { ascending: true });
  if (messages.error) fail(messages.error);

  return (sessions.data ?? []).map((session) => {
    const own = (messages.data ?? []).filter((m) => m.session_id === session.id);
    return {
      id: session.id,
      createdAt: session.created_at,
      title: titleOf(own.find((m) => m.role === 'user')?.text ?? ''),
      messages: own.length,
    };
  });
}

/** The first question without the file marker; the file's name when nothing was typed. */
const titleOf = (first: string) => {
  const { text, file } = splitMarker(first);
  return text.trim() || file || '';
};

export function useSessions() {
  return useQuery({ queryKey: ['advisor', 'sessions'], queryFn: fetchSessions, staleTime: 0 });
}

/** Stores a question and its answer, in that order. Returns the chat they went into. */
export async function saveExchange(
  question: string,
  answer: string,
  choice?: SessionChoice,
): Promise<string> {
  let session = choice === undefined ? await latestSessionId() : choice;
  if (!session) {
    const created = await supabase.from('ai_advisor_sessions').insert({}).select('id').single();
    if (created.error) fail(created.error);
    session = created.data.id;
  }
  // Separate inserts, so their creation times keep the question first.
  for (const row of [
    { role: 'user', text: question },
    { role: 'model', text: answer },
  ]) {
    const { error } = await supabase
      .from('ai_advisor_messages')
      .insert({ ...row, session_id: session });
    if (error) fail(error);
  }
  return session!;
}

/** Notes in the chat what a confirmed change did. */
export async function saveNote(text: string, session: string): Promise<void> {
  const { error } = await supabase
    .from('ai_advisor_messages')
    .insert({ role: 'model', text, session_id: session });
  if (error) fail(error);
}

/** Reads fresh data, and only for what was mentioned. */
export async function loadContextData(
  client: QueryClient,
  kinds: MentionKind[],
  period: Period,
): Promise<ContextData> {
  const wants = (kind: MentionKind) => kinds.includes(kind);
  const read = <T>(queryKey: string[], queryFn: () => Promise<T>) =>
    client.fetchQuery({ queryKey, queryFn, staleTime: 0 });

  const [transactions, budgets, wallets, goals, debts, recurring] = await Promise.all([
    wants('transactions') ? read(['transactions'], fetchTransactions) : undefined,
    wants('budgets')
      ? read(['budgets', 'period', period.label], () => fetchBudgets(period.label))
      : undefined,
    // Transactions need wallet names too. The wallet list itself is only sent when mentioned.
    wants('wallets') || wants('transactions') ? read(['wallets'], fetchWallets) : undefined,
    wants('goals') ? read(['goals'], fetchGoals) : undefined,
    wants('debts') ? read(['debts'], fetchDebts) : undefined,
    wants('recurring') ? read(['recurring'], fetchRules) : undefined,
  ]);
  return { transactions, budgets, wallets, goals, debts, recurring };
}

export async function askAdvisor(input: {
  message: string;
  context: string;
  history: Pick<Message, 'role' | 'text'>[];
}): Promise<string> {
  // `actions` tells the server this app can show and run the advisor's changes.
  const data = await callFunction('advisor', 'advisor', { ...input, actions: true });
  if (typeof data?.reply !== 'string') throw new Error('advisor.errors.failed');
  return data.reply;
}
