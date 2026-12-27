// story: C3-04 · screens M07, /profile/documents (OQ-226) · An open task is linked from home and
// from the wizard: a document to /profile/documents, a new ID check to the ID check (M05). Never why.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { KycTasksBanner } from './tasks-banner';

afterEach(cleanup);
const task = (kind: 'UPLOAD' | 'ID_CHECK') => ({
  id: '5d0b6f0e-3c1a-4c55-9a3e-0b1a2c3d4e5f',
  kind,
  docType: kind === 'UPLOAD' ? 'PROOF_OF_ADDRESS' : null,
});

describe('KycTasksBanner (C3-04)', () => {
  it('C3-04 a document asked for links to /profile/documents', () => {
    render(<KycTasksBanner tasks={[task('UPLOAD')]} />);
    expect(screen.getByRole('link', { name: 'Send documents' }).getAttribute('href')).toBe(
      '/profile/documents',
    );
    expect(document.body.textContent).not.toMatch(/reason|review|compliance/i);
  });

  it('C3-04 a new ID check links to the ID check, not to the review', () => {
    render(<KycTasksBanner tasks={[task('ID_CHECK')]} />);
    expect(screen.getByRole('link', { name: 'Do your ID check again' }).getAttribute('href')).toBe(
      '/onboarding/kyc/document',
    );
  });

  it('shows nothing without tasks', () => {
    const { container } = render(<KycTasksBanner tasks={[]} />);
    expect(container.textContent).toBe('');
  });
});
