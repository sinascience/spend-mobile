import { MAX_CONTEXT } from './context';

/** A file or photo read on the phone. Only its text is sent, inside the context. */
export interface Attachment {
  name: string;
  text: string;
  kind: 'csv' | 'txt' | 'photo';
}

const DATE = /^(?:\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4})/;

/**
 * Account and card numbers (10+ digits, spaces or dashes allowed) never leave the phone. A run
 * that starts with a date keeps the date, so "2026-11-02 10:30:00" survives; the rest is checked
 * again. Same rule as the web app.
 */
export const redactLongDigits = (text: string): string =>
  text.replace(/\d(?:[ -]?\d){9,}/g, (run) => {
    const date = DATE.exec(run)?.[0];
    return date ? date + redactLongDigits(run.slice(date.length)) : '[…]';
  });

/** Statement file names often carry the account number, and a name may not add lines. */
const safeName = (name: string) => redactLongDigits(name.replace(/[\r\n|]+/g, ' ').trim());

/** The section the server reads as the user's document. The header must match the web app's. */
export function attachedSection(name: string, text: string): string {
  return `## Attached file: ${safeName(name)}\n${redactLongDigits(text.trim())}`;
}

// The saved-marker format is shared with the web app: a first line "📎 <name>", then the question.
const MARK = '📎 ';

/** The question as saved in the chat: only the file's name is kept, never its contents. */
export const withMarker = (question: string, file: Attachment) =>
  `${MARK}${safeName(file.name)}\n${question}`;

/** A saved user message split back into the attached file's name, if any, and its text. */
export function splitMarker(saved: string): { text: string; file: string | null } {
  if (!saved.startsWith(MARK)) return { text: saved, file: null };
  const end = saved.indexOf('\n');
  return end < 0
    ? { file: saved.slice(MARK.length), text: '' }
    : { file: saved.slice(MARK.length, end), text: saved.slice(end + 1) };
}

/** The extension in capitals (CSV, PDF, XLSX); null for a photo, which shows a translated label. */
export function fileType(name: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1];
  // A photo read on the phone is named "Photo text", without an extension.
  if (!ext || /^(jpe?g|png|webp|heic|gif|bmp)$/i.test(ext)) return null;
  return ext.toUpperCase();
}

/** The context with the file last. Refuses rather than cutting the file short. */
export function withAttachment(context: string, file: Attachment): string {
  const full = [context, attachedSection(file.name, file.text)].filter(Boolean).join('\n\n');
  if (full.length > MAX_CONTEXT) throw new Error('advisor.errors.file_too_long');
  return full;
}

/** Rows for a CSV, characters otherwise: what the chip shows. */
export const sizeOf = (file: Attachment) =>
  file.kind === 'csv'
    ? { rows: file.text.split('\n').filter((line) => line.trim()).length }
    : { chars: file.text.length };
