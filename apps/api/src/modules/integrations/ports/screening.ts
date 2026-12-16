// story: P8-01 · 12 §2 (ScreeningPort) · rule 9 · Sanctions and PEP screening is reached only
// through this port. The offline mock is in ../mocks; the live adapter comes with its provider
// story, credentials from Vault. screenEntity, monitor and webhooks arrive with P8-02..06.

export interface ScreeningRequest {
  /** Deterministic reference (rule 5): the same subject of the same transfer, the same reference. */
  readonly ref: string;
  readonly name: string;
  /** ISO 3166-1 alpha-2; 'ZZ' when not known. */
  readonly country: string;
}

export interface ScreeningResult {
  readonly outcome: 'CLEAR' | 'POTENTIAL_MATCH';
}

export interface ScreeningPort {
  /** Throws when the check could not be made: a caller must never read that as CLEAR. */
  screenPerson(req: ScreeningRequest): Promise<ScreeningResult>;
}
