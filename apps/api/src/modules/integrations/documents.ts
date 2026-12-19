// story: P10-01, P10-02 · rule 9 · EC-ST-14 · Which storage and scan adapters the API uses. Only the
// offline mocks exist yet (live Supabase Storage and the hosted scan API come with P10-01-T2 and
// P10-02), selected by CONNECTOR_MODE=mock and refused in production.
import { MockInProductionError } from './messaging';
import { mockMalwareScan } from './mocks/mock-malware-scan';
import { mockObjectStorage, type MockObjectStorage } from './mocks/mock-object-storage';
import type { MalwareScanPort } from './ports/malware-scan';

export interface DocumentPorts {
  readonly storage: MockObjectStorage;
  readonly scan: MalwareScanPort;
}

export function documentPorts(
  mode: string | undefined,
  apiBaseUrl: string,
  dir?: string,
  deployment: string | undefined = process.env.VERCEL_ENV,
): DocumentPorts {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    const storage = mockObjectStorage(apiBaseUrl, dir);
    return { storage, scan: mockMalwareScan(storage) };
  }
  throw new Error(`no live storage adapter yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`);
}
