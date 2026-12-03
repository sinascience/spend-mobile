import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { ArrowUp, ChevronLeft, ChevronRight, FileText, History, Paperclip, X } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ErrorText } from '@/components/field';
import { LoadState } from '@/components/load-state';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { useCutoff } from '@/features/cutoff/api/cutoff';
import {
  addMonths,
  DEFAULT_CUTOFF,
  periodEnd,
  periodOf,
  periodStart,
  todayLocal,
} from '@/features/cutoff/domain/cutoff';
import { pickTextFile } from '@/features/inbox/api/pick-file';
import { readText } from '@/features/scan/api/ocr';
import { pickFromGallery } from '@/features/scan/api/pick-photo';
import { useI18n } from '@/i18n';
import { features } from '@/lib/features';
import { invalidateMoney } from '@/lib/query-client';
import { useSingleFlight } from '@/lib/use-single-flight';
import { cn } from '@/lib/utils';

import { askAdvisor, loadContextData, saveExchange, saveNote, useMessages } from '../api/advisor';
import { ChangeError, runChanges } from '../api/apply-changes';
import { importTransactions, moveTransactions, PartialApplyError } from '../api/apply-proposal';
import { openChat, useChatSession } from '../api/chat-session';
import { ProposalCard, type Resolved } from '../components/proposal-card';
import {
  splitReply,
  waitsForConfirm,
  type Change,
  type Proposal,
  type SplitReply,
} from '../domain/actions';
import {
  fileType,
  sizeOf,
  splitMarker,
  withAttachment,
  withMarker,
  type Attachment,
} from '../domain/attachment';
import { buildContext, MAX_CONTEXT, todayLine, type Period, type RefMap } from '../domain/context';
import { receipt } from '../domain/receipt';
import { fetchCategories } from '@/features/categories/api/categories';
import {
  completeMention,
  findMentions,
  mentionWord,
  PERIOD_KINDS,
  suggestMentions,
} from '../domain/mentions';

function Bubble({ mine, children }: { mine: boolean; children: string }) {
  const { t } = useI18n();
  // A question saved with a file ends with its name; the contents are never kept.
  const { text, file } = mine ? splitMarker(children) : { text: children, file: null };
  return (
    <View
      className={cn(
        'max-w-[88%] gap-2 rounded-3xl px-4 py-3',
        mine ? 'bg-primary self-end' : 'bg-card border-border self-start border',
      )}>
      {file && (
        <View className="bg-primary-foreground/15 flex-row items-center gap-2 self-start rounded-2xl px-3 py-2">
          <Icon as={FileText} size={18} className="text-primary-foreground" />
          <View className="shrink">
            <Text className="text-primary-foreground text-sm font-medium" numberOfLines={1}>
              {file}
            </Text>
            <Text className="text-primary-foreground/70 text-xs">
              {fileType(file) ?? t('advisor.attach.photo')}
            </Text>
          </View>
        </View>
      )}
      <Text selectable className={cn('text-sm leading-6', mine && 'text-primary-foreground')}>
        {text}
      </Text>
    </View>
  );
}

/** Chat about your money. Only the records mentioned with "@" are sent along. */
export function AdvisorScreen() {
  const { t, locale, errorText, formatMonth, formatCurrency } = useI18n();
  const insets = useSafeAreaInsets();
  const client = useQueryClient();
  const choice = useChatSession((s) => s.choice);
  const messages = useMessages(choice);
  const cutoffQuery = useCutoff();
  const run = useSingleFlight();
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [text, setText] = useState('');
  const [monthsBack, setMonthsBack] = useState(0);
  // The question being answered, and how long the chat was when it was sent.
  const [pending, setPending] = useState<{ text: string; after: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The change proposed by the last answer. Only kept here: reopening the chat never offers it again.
  const [offer, setOffer] = useState<{
    proposal: Proposal | null;
    error: string | null;
    session: string;
    /** What the refs in the answer point at, from the data sent with the question. */
    refs?: RefMap;
    period?: Period;
  } | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  // One file or photo per message, read on the phone. Only its text is sent.
  const [file, setFile] = useState<Attachment | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [attaching, setAttaching] = useState(false);

  const cutoff = cutoffQuery.data ?? DEFAULT_CUTOFF;
  const label = addMonths(periodOf(todayLocal(), cutoff), -monthsBack);
  const period = { label, start: periodStart(label, cutoff), end: periodEnd(label, cutoff) };
  const mentions = findMentions(text);
  const suggestions = suggestMentions(text, locale);
  const usesPeriod = mentions.some((kind) => PERIOD_KINDS.includes(kind));

  const send = () =>
    run(async () => {
      const question = text.trim();
      // The period must follow the saved cut-off, so wait until it is known.
      if (!question || cutoffQuery.isPending || applying) return;
      setError(null);
      setOffer(null);
      setApplyError(null);
      const attached = file;
      // What the chat keeps: the question, plus the file's name when one is attached.
      const saved = attached ? withMarker(question, attached) : question;
      setPending({ text: saved, after: messages.data?.length ?? 0 });
      // The bubble takes over the question and the file, so the box is free right away.
      setText('');
      setFile(null);
      let answered: { split: SplitReply; session: string; refs: RefMap; period: Period } | null =
        null;
      try {
        const kinds = findMentions(question);
        const data = await loadContextData(client, kinds, period);
        const refs: RefMap = new Map();
        const mentioned = buildContext(kinds, data, period, todayLocal(), refs);
        if (mentioned.length > MAX_CONTEXT) throw new Error('advisor.errors.context_too_long');
        // A statement often prints day and month only, so a lone file still gets today's date.
        const context = attached
          ? withAttachment(mentioned || todayLine(todayLocal()), attached)
          : mentioned;
        const answer = await askAdvisor({
          message: question,
          context,
          history: (messages.data ?? []).slice(-10).map(({ role, text: body }) => ({
            role,
            text: body,
          })),
        });
        // The block itself is not saved: it is shown as a card instead.
        const split = splitReply(answer);
        const session = await saveExchange(saved, split.text || t('advisor.action.proposed'), choice);
        answered = { split, session, refs, period };
        // Stay in the chat this went into (the history button is off while sending).
        openChat(session);
        await client.invalidateQueries({ queryKey: ['advisor'] });
        setMonthsBack(0);
      } catch (err) {
        // The question goes back into the box, so it can be sent again.
        setText(question);
        setFile(attached);
        setError(errorText(err));
      } finally {
        setPending(null);
      }
      // Outside the try above: the question is saved by now, so a failed change must not put it
      // back in the box, where sending it again would make the changes twice.
      if (answered) await handleProposal(answered);
    });

  /** Reads a CSV/TXT file or the text of a photo into the chip. Nothing leaves the phone here. */
  const attach = (kind: 'file' | 'photo') =>
    run(async () => {
      setChoosing(false);
      setError(null);
      setAttaching(true);
      try {
        let picked: Attachment | null = null;
        if (kind === 'file') {
          const chosen = await pickTextFile();
          if (chosen) {
            // The picker lets spreadsheet types through for CSVs; real Excel or PDF is web-only.
            if (/\.(xlsx?|pdf)$/i.test(chosen.name) || chosen.text.includes('\0')) {
              throw new Error('advisor.attach.notText');
            }
            const csv = chosen.name.toLowerCase().endsWith('.csv');
            picked = { ...chosen, kind: csv ? 'csv' : 'txt' };
          }
        } else {
          // Text recognition is native code: not in Expo Go or on web.
          if (!features.receiptScan) throw new Error('advisor.attach.photoBuildOnly');
          const uri = await pickFromGallery();
          if (uri) {
            // Only the recognised text is kept; the photo itself never leaves the phone.
            picked = { name: t('advisor.attach.photoName'), text: await readText(uri), kind: 'photo' };
          }
        }
        if (!picked) return;
        if (!picked.text.trim()) throw new Error('advisor.attach.empty');
        // Refused now rather than after the question is typed.
        withAttachment('', picked);
        setFile(picked);
      } catch (err) {
        setError(errorText(err));
      } finally {
        setAttaching(false);
      }
    });

  const size = file && sizeOf(file);
  const sent = [
    ...mentions.map((kind) => `@${mentionWord(kind, locale)}`),
    ...(file ? [file.name] : []),
  ];

  /** Why a change failed, in the user's words. */
  const reasonOf = (reason: unknown) =>
    reason instanceof ChangeError
      ? t(reason.message as never, reason.params)
      : errorText(reason);

  /** Runs changes in order and saves a receipt in the chat. Returns how many were made. */
  const runAndNote = async (changes: Change[], refs: RefMap, asked: Period, session: string) => {
    setApplying(true);
    const words = { t, money: formatCurrency };
    let done = changes.length;
    let note: string;
    try {
      await runChanges(changes, refs, asked);
      note = receipt(changes, done, refs, words);
    } catch (err) {
      done = err instanceof PartialApplyError ? err.done : 0;
      note = receipt(changes, done, refs, words, reasonOf(err instanceof PartialApplyError ? err.reason : err));
    } finally {
      await invalidateMoney(client);
      setApplying(false);
    }
    // Budgets only count categories that exist, so a new name is pointed out.
    const used = changes
      .slice(0, done)
      .map((change) =>
        change.kind === 'transaction' && change.op !== 'delete'
          ? 'fields' in change
            ? change.fields.category
            : change.category
          : undefined,
      )
      .filter((name): name is string => !!name);
    if (used.length) {
      const known = new Set((await fetchCategories().catch(() => [])).map((c) => c.name));
      const unknown = [...new Set(used)].filter((name) => !known.has(name));
      if (unknown.length && known.size) {
        note += `\n${t('advisor.action.unknownCategories', { list: unknown.join(', ') })}`;
      }
    }
    // Shown where it is always visible: no card may be open.
    await saveNote(note, session).catch(() => setError(note));
    await client.invalidateQueries({ queryKey: ['advisor'] });
    return done;
  };

  /** Creates and edits run now; deletes, imports and moves wait on a card. */
  const handleProposal = async (answered: {
    split: SplitReply;
    session: string;
    refs: RefMap;
    period: Period;
  }) => {
    const { split, session, refs, period: asked } = answered;
    const { proposal, error: blockError } = split;
    if (proposal?.kind !== 'changes') {
      if (proposal || blockError) setOffer({ proposal, error: blockError, session });
      return;
    }
    const now = proposal.changes.filter((change) => !waitsForConfirm(change));
    const later = proposal.changes.filter(waitsForConfirm);
    if (now.length) {
      const done = await runAndNote(now, refs, asked, session);
      // When something failed, what was asked after it is not offered either: the user can ask again.
      if (done < now.length) return;
    }
    if (later.length) {
      setOffer({ proposal: { kind: 'changes', changes: later }, error: null, session, refs, period: asked });
    }
  };

  /** Runs the confirmed change, then notes what was done in the chat. */
  const apply = (resolved: Resolved) =>
    run(async () => {
      if (!offer?.proposal) return;
      if (resolved.kind === 'changes') {
        const done = await runAndNote(resolved.changes, offer.refs ?? new Map(), offer.period ?? period, offer.session);
        // What was done is gone from the card, so trying again does not repeat it.
        setOffer(
          done < resolved.changes.length
            ? { ...offer, proposal: { kind: 'changes', changes: resolved.changes.slice(done) } }
            : null,
        );
        return;
      }
      setApplying(true);
      setApplyError(null);
      try {
        const count = String(
          resolved.kind === 'import'
            ? await importTransactions(resolved.walletId, resolved.rows)
            : await moveTransactions(resolved.transactions, resolved.toWalletId),
        );
        const note =
          resolved.kind === 'import'
            ? t('advisor.action.importDone', { count, wallet: resolved.walletName })
            : t('advisor.action.moveDone', { count, from: resolved.from, to: resolved.to });
        setOffer(null);
        await saveNote(note, offer.session).catch(() => {});
        await client.invalidateQueries({ queryKey: ['advisor'] });
      } catch (err) {
        if (err instanceof PartialApplyError) {
          setApplyError(t('advisor.action.partial', { done: String(err.done), total: String(err.total) }));
          // What was saved is gone from the card, so trying again does not add it twice.
          if (resolved.kind === 'import' && offer.proposal.kind === 'import') {
            setOffer({ ...offer, proposal: { ...offer.proposal, rows: resolved.rows.slice(err.done) } });
          }
        } else {
          setApplyError(t('advisor.action.failed'));
        }
      } finally {
        await invalidateMoney(client);
        setApplying(false);
      }
    });

  return (
    <KeyboardAvoidingView
      behavior="padding"
      className="bg-background flex-1"
      style={{ paddingTop: insets.top + 16 }}>
      <View className="w-full max-w-xl self-center px-5 pb-3">
        <PageHeader
          title={t('advisor.title')}
          right={
            <Button
              variant="ghost"
              size="icon"
              className="-mr-2.5 active:bg-transparent active:opacity-50 dark:active:bg-transparent"
              accessibilityLabel={t('advisor.history')}
              disabled={!!pending || applying}
              onPress={() => {
                setOffer(null);
                setApplyError(null);
                router.push('/advisor-history');
              }}>
              <Icon as={History} size={24} />
            </Button>
          }
        />
      </View>

      <ScrollView
        ref={scroll}
        className="flex-1"
        contentContainerClassName="w-full max-w-xl gap-3 self-center px-5 pb-4"
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
        {!messages.data ? (
          <LoadState failed={messages.isError} />
        ) : (
          <>
            <Bubble mine={false}>{t('advisor.greeting')}</Bubble>
            {messages.data.map((message) => (
              <Bubble key={message.id} mine={message.role === 'user'}>
                {message.text}
              </Bubble>
            ))}
            {offer && (
              <ProposalCard
                proposal={offer.proposal}
                refs={offer.refs}
                error={offer.error}
                applyError={applyError}
                applying={applying}
                onConfirm={apply}
                onDismiss={() => {
                  if (applying) return;
                  setOffer(null);
                  setApplyError(null);
                }}
              />
            )}
            {pending && (
              <>
                {/* hidden once the saved question has arrived, so it never shows twice */}
                {messages.data.length <= pending.after && <Bubble mine>{pending.text}</Bubble>}
                <View className="flex-row items-center gap-2 self-start py-2">
                  <ActivityIndicator className="text-muted-foreground" />
                  <Text className="text-muted-foreground text-sm">{t('advisor.typing')}</Text>
                </View>
              </>
            )}
            {messages.data.length === 0 && !pending && (
              <View className="gap-2">
                {(['advisor.prompt1', 'advisor.prompt2', 'advisor.prompt3'] as const).map((key) => (
                  <Button
                    key={key}
                    variant="outline"
                    className="h-auto py-3"
                    onPress={() => setText(t(key))}>
                    <Text className="flex-1 text-sm">{t(key)}</Text>
                  </Button>
                ))}
              </View>
            )}
          </>
        )}
      </ScrollView>

      <View
        className="border-border bg-background w-full max-w-xl gap-2 self-center border-t px-5 pt-3"
        style={{ paddingBottom: insets.bottom + 12 }}>
        <ErrorText>{error}</ErrorText>

        {suggestions.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="gap-2"
            keyboardShouldPersistTaps="handled">
            {suggestions.map((kind) => (
              <Pressable
                key={kind}
                role="button"
                onPress={() => setText(completeMention(text, kind, locale))}
                className="bg-card border-border active:bg-muted h-10 justify-center rounded-full border px-4">
                <Text className="text-sm font-medium">@{mentionWord(kind, locale)}</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : (
          // What leaves the app with the next message.
          <Text className="text-muted-foreground px-1 text-xs">
            {sent.length ? t('advisor.sending', { list: sent.join(', ') }) : t('advisor.sendingNothing')}
          </Text>
        )}

        {usesPeriod && (
          <View className="flex-row items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              accessibilityLabel={t('cutoff.previousMonth')}
              onPress={() => setMonthsBack(monthsBack + 1)}>
              <Icon as={ChevronLeft} size={18} />
            </Button>
            <Text className="flex-1 text-center text-sm font-medium">{formatMonth(label)}</Text>
            <Button
              variant="outline"
              size="icon"
              accessibilityLabel={t('cutoff.nextMonth')}
              disabled={monthsBack === 0}
              onPress={() => setMonthsBack(monthsBack - 1)}>
              <Icon as={ChevronRight} size={18} />
            </Button>
          </View>
        )}

        {file && size && (
          <View className="bg-card border-border flex-row items-center gap-2 self-start rounded-full border py-1 pr-1 pl-4">
            <Text className="max-w-56 text-sm font-medium" numberOfLines={1}>
              {file.name}
            </Text>
            <Text className="text-muted-foreground text-xs">
              {'rows' in size
                ? t('advisor.attach.rows', { count: String(size.rows) })
                : t('advisor.attach.chars', { count: String(size.chars) })}
            </Text>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              accessibilityLabel={t('advisor.attach.remove')}
              disabled={!!pending}
              onPress={() => setFile(null)}>
              <Icon as={X} size={16} />
            </Button>
          </View>
        )}

        {choosing && !pending && !applying && (
          <View className="flex-row gap-2">
            <Button variant="outline" className="flex-1" onPress={() => attach('file')}>
              <Text className="text-sm">{t('advisor.attach.file')}</Text>
            </Button>
            <Button variant="outline" className="flex-1" onPress={() => attach('photo')}>
              <Text className="text-sm">{t('advisor.attach.photo')}</Text>
            </Button>
          </View>
        )}

        <View className="flex-row items-end gap-2">
          <Button
            variant="outline"
            className="h-14 w-14 px-0"
            accessibilityLabel={t('advisor.attach.title')}
            disabled={!!pending || applying || attaching || !messages.data}
            onPress={() => setChoosing(!choosing)}>
            {attaching ? <ActivityIndicator /> : <Icon as={Paperclip} size={20} />}
          </Button>
          <Input
            multiline
            className="h-auto max-h-32 min-h-14 flex-1 rounded-3xl py-4"
            accessibilityLabel={t('advisor.placeholder')}
            placeholder={t('advisor.placeholder')}
            value={text}
            onChangeText={setText}
            editable={!pending}
            maxLength={20000}
          />
          <Button
            className="h-14 w-14 px-0"
            accessibilityLabel={t('advisor.send')}
            disabled={!text.trim() || !!pending || applying || attaching || !messages.data}
            onPress={send}>
            <Icon as={ArrowUp} size={22} className="text-primary-foreground" />
          </Button>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}
