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

// ponytail: the saved-marker format shared with the web app lives only in these two functions.
const MARKER = /\n\n📎 ([^\n]+)$/;

/** The question as saved in the chat: only the file's name is kept, never its contents. */
export const withMarker = (question: string, file: Attachment) =>
  `${question}\n\n📎 ${safeName(file.name)}`;

/** A saved question split back into its text and the attached file's name, if any. */
export function splitMarker(saved: string): { text: string; file: string | null } {
  const found = MARKER.exec(saved);
  return found ? { text: saved.slice(0, found.index), file: found[1] } : { text: saved, file: null };
}

/** "CSV", "TXT", "PDF" or "Excel" from the name; null for a photo, which has no extension. */
export function fileType(name: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
  if (!ext) return null;
  return ext === 'xls' || ext === 'xlsx' ? 'Excel' : ext.toUpperCase();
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
