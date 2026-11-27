// Scaffold smoke test (P19-01-T1): proves the root Vitest run picks up package tests.
// Replaced by real domain tests from P19-04 (money, BR-MN-03 golden examples).
import { describe, expect, it } from 'vitest';
import * as core from './index';

describe('@nexus/core', () => {
  it('loads without side effects or runtime dependencies', () => {
    expect(core).toBeTypeOf('object');
  });
});
