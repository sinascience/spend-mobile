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

/** The section the server reads as the user's document. The header must match the web app's. */
export function attachedSection(name: string, text: string): string {
  // Statement file names often carry the account number too.
  const safeName = redactLongDigits(name.replace(/[\r\n|]+/g, ' ').trim());
  return `## Attached file: ${safeName}\n${redactLongDigits(text.trim())}`;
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
