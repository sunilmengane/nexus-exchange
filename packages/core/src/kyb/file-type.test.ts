// story: C3-04, C4-12 · BR-KYB-10 · The file's real type from its first bytes (PDF, JPEG, PNG: the
// types document.doc_type allows), so a file is never stored as a type it is not.
import { describe, expect, it } from 'vitest';
import { fileTypeMatches, sniffFileType } from './file-type';

const bytes = (...b: number[]) => new Uint8Array(b);
/** ASCII text as bytes (core has no TextEncoder: no DOM or Node types). */
const ascii = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

describe('sniffFileType (C3-04)', () => {
  it('reads PDF, JPEG and PNG from their magic bytes', () => {
    expect(sniffFileType(ascii('%PDF-1.7\n'))).toBe('application/pdf');
    expect(sniffFileType(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10))).toBe('image/jpeg');
    expect(sniffFileType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe(
      'image/png',
    );
  });

  it('anything else, or too short, is unknown', () => {
    expect(sniffFileType(ascii('GIF89a'))).toBeNull();
    expect(sniffFileType(bytes(0xff, 0xd8))).toBeNull();
    expect(sniffFileType(bytes())).toBeNull();
  });

  it('C3-04 a file matches only the type it was declared as', () => {
    const pdf = ascii('%PDF-1.4 x');
    expect(fileTypeMatches('application/pdf', pdf)).toBe(true);
    expect(fileTypeMatches('image/png', pdf)).toBe(false);
    expect(fileTypeMatches('application/pdf', ascii('not a pdf'))).toBe(false);
    // Spelled with a different case or parameters, the declared type is still the same.
    expect(fileTypeMatches('Application/PDF; charset=binary', pdf)).toBe(true);
  });
});
