// story: C3-04, C4-12 · BR-KYB-10 · rule 11 · A document's real type from its first bytes, without
// any library: the browser declares a type, and the file is accepted only when its magic bytes say
// the same. Only the types document.doc_type allows (PDF, JPEG, PNG) are known.

export type SniffedFileType = 'application/pdf' | 'image/jpeg' | 'image/png';

/** How many leading bytes the check needs. */
export const FILE_TYPE_HEAD_BYTES = 16;

const SIGNATURES: readonly { type: SniffedFileType; bytes: readonly number[] }[] = [
  { type: 'application/pdf', bytes: [0x25, 0x50, 0x44, 0x46] }, // %PDF
  { type: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { type: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
];

export function sniffFileType(head: Uint8Array): SniffedFileType | null {
  for (const sig of SIGNATURES) {
    if (head.length >= sig.bytes.length && sig.bytes.every((b, i) => head[i] === b)) {
      return sig.type;
    }
  }
  return null;
}

/** The declared type (case and parameters aside) is the file's real one. */
export function fileTypeMatches(declaredMime: string, head: Uint8Array): boolean {
  const declared = declaredMime.split(';')[0]?.trim().toLowerCase() ?? '';
  return sniffFileType(head) === declared;
}
