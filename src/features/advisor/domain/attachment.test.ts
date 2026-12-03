/// <reference types="bun" />
import { describe, expect, it } from 'bun:test';

import {
  attachedSection,
  fileType,
  redactLongDigits,
  sizeOf,
  splitMarker,
  withAttachment,
  withMarker,
} from './attachment';
import { MAX_CONTEXT } from './context';

describe('redactLongDigits', () => {
  it('removes account and card numbers, with spaces or dashes', () => {
    expect(redactLongDigits('rek 1234567890 kartu 4111 1111 1111 1111 va 123-456-789-0')).toBe(
      'rek […] kartu […] va […]',
    );
  });

  it('keeps short numbers, amounts and date-times', () => {
    expect(redactLongDigits('2026-11-02 10:30:00 | 150000 | 123456789')).toBe(
      '2026-11-02 10:30:00 | 150000 | 123456789',
    );
    expect(redactLongDigits('02-11-2026 1234567890')).toBe('02-11-2026 […]');
  });
});

describe('attached file', () => {
  it('puts the text under the shared header, name cleaned and redacted', () => {
    expect(attachedSection('bca 1234567890|\nnov.csv', ' a,b\n1,2 ')).toBe(
      '## Attached file: bca […] nov.csv\na,b\n1,2',
    );
  });

  it('goes last after the mentions, or alone', () => {
    const file = { name: 'a.txt', text: 'hi', kind: 'txt' as const };
    expect(withAttachment('Today: x.', file)).toBe('Today: x.\n\n## Attached file: a.txt\nhi');
    expect(withAttachment('', file)).toBe('## Attached file: a.txt\nhi');
  });

  it('refuses a file that does not fit instead of cutting it', () => {
    const file = { name: 'big.csv', text: 'x'.repeat(MAX_CONTEXT), kind: 'csv' as const };
    expect(() => withAttachment('', file)).toThrow('advisor.errors.file_too_long');
  });

  it('saves only the name with the question and reads it back', () => {
    const saved = withMarker('import these', { name: 'bca 1234567890.csv', text: 'x', kind: 'csv' });
    // Same rows as the web app: the marker is the first line.
    expect(saved).toBe('📎 bca […].csv\nimport these');
    expect(splitMarker(saved)).toEqual({ text: 'import these', file: 'bca […].csv' });
    expect(splitMarker('📎 a.pdf')).toEqual({ text: '', file: 'a.pdf' });
    expect(splitMarker('just a question')).toEqual({ text: 'just a question', file: null });
  });

  it('names the type from the extension, none for a photo', () => {
    expect(fileType('a.csv')).toBe('CSV');
    expect(fileType('a.xlsx')).toBe('XLSX');
    expect(fileType('IMG_1.JPG')).toBeNull();
    expect(fileType('Photo text')).toBeNull();
  });

  it('counts rows for CSV and characters otherwise', () => {
    expect(sizeOf({ name: 'a.csv', text: 'h\n1\n\n2\n', kind: 'csv' })).toEqual({ rows: 3 });
    expect(sizeOf({ name: 'p', text: 'abc', kind: 'photo' })).toEqual({ chars: 3 });
  });
});
