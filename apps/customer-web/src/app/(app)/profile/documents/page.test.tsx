// story: C3-04 · screen: /profile/documents · The tasks the customer is asked for: the document
// only, never a reason or the reviewer's template (rule 12); a new ID check has no upload.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DocumentsPage from './page';

const tasks = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api/account-source', () => ({ listKycTasks: tasks }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);

const task = (over: Record<string, unknown>) => ({
  id: '5d0b6f0e-3c1a-4c55-9a3e-0b1a2c3d4e5f',
  kind: 'UPLOAD',
  docType: 'PROOF_OF_ADDRESS',
  status: 'OPEN',
  createdAt: '2026-12-26T10:00:00.000Z',
  ...over,
});

describe('Documents page (C3-04)', () => {
  it('C3-04 lists the document asked for with an upload, and nothing about why', async () => {
    tasks.mockResolvedValue([task({})]);
    render(await DocumentsPage());
    const card = screen.getByRole('region', { name: 'Proof of address' });
    expect(card.textContent).not.toMatch(/reason|review|compliance|template/i);
    expect(screen.getByLabelText('Choose a file: Proof of address')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Upload' })).toBeTruthy();
  });

  it('C3-04 a new ID check is shown without an upload', async () => {
    tasks.mockResolvedValue([task({ kind: 'ID_CHECK', docType: null })]);
    render(await DocumentsPage());
    expect(screen.getByRole('region', { name: 'Do your ID check again' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Do your ID check again' }).getAttribute('href')).toBe(
      '/onboarding/kyc/document',
    );
  });

  it('says when nothing is needed', async () => {
    tasks.mockResolvedValue([]);
    render(await DocumentsPage());
    expect(screen.getByText("There's nothing we need from you right now.")).toBeTruthy();
  });
});
