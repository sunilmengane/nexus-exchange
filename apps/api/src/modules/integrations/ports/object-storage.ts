// story: P10-01, C4-12 · 08 §6.13 (files) · 12 · rules 9, 11 · Files are stored only through this port:
// Supabase Storage private buckets in every environment (live adapter with P10-01-T2, its service
// key only in packages/db/admin), the offline mock in ../mocks. Browsers upload with a short-lived
// signed URL straight into `quarantine`; nothing is readable until the scan has passed and the API
// has moved it to `documents`. Downloads are 60-second signed URLs issued after permission checks.

export type StorageBucket = 'quarantine' | 'documents';

export interface SignedUpload {
  readonly url: string;
  readonly method: 'PUT';
  /** Headers the browser must send with the upload. */
  readonly headers: Readonly<Record<string, string>>;
  readonly expiresAt: Date;
}

export interface StoredObject {
  readonly sizeBytes: number;
  readonly sha256: string;
  /** The first bytes (up to 16), for the file's real type (C3-04: its magic bytes). */
  readonly head: Uint8Array;
}

export interface ObjectStoragePort {
  signedUploadUrl(req: {
    bucket: StorageBucket;
    path: string;
    mime: string;
    sizeBytes: number;
    expiresInSeconds: number;
  }): Promise<SignedUpload>;
  /**
   * Server-side write of bytes the API fetched itself (P9-01: the ID provider's images). Into
   * `quarantine` only, so the file is scanned like any upload before it reaches `documents`.
   * Idempotent: writing the same path again replaces the unscanned object.
   */
  put(req: { bucket: 'quarantine'; path: string; mime: string; body: Uint8Array }): Promise<void>;
  /** Null when nothing has been uploaded there. */
  stat(req: { bucket: StorageBucket; path: string }): Promise<StoredObject | null>;
  /** Idempotent: moving an object that is already at the destination succeeds. */
  move(req: { from: StorageBucket; to: StorageBucket; path: string }): Promise<void>;
  signedDownloadUrl(req: {
    bucket: StorageBucket;
    path: string;
    fileName: string;
    expiresInSeconds: number;
  }): Promise<string>;
}
