// story: C2-01 · 04a C2-01 AC1 ("not in breached list") · 13 §1 · rule 9 · Breached passwords are
// checked only through this port. The live adapter (Have I Been Pwned range API) sends nothing but
// the first five hex characters of the password's SHA-1 (k-anonymity) and compares the returned
// suffixes locally. Only the offline mock exists yet (../mocks).

export interface BreachedPasswordPort {
  /**
   * Whether the password with this SHA-1 (upper-case hex, split 5 + 35) is in the breached list.
   * Null when the service cannot answer: the caller fails open and counts it.
   */
  isBreached(sha1Prefix5: string, suffix: string): Promise<boolean | null>;
}
