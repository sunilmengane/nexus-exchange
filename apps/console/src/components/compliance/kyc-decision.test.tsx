// story: T4-01 · rules 12, 14 · The KYC decision buttons come from the API's `actions` array; each
// decision sends what it needs (tier, internal reason code or template) and a rationale; a 🔐 refusal
// asks for the emailed code and repeats the same decision with the token.
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { KycDecisionForm, type KycDecisionAction } from './kyc-decision';

afterEach(cleanup);

const ID = '7fc5c999-4423-4e7d-8ba2-b3f00ad218aa';
const TIERS = ['T1', 'T2'];
const REASONS = ['DOCUMENT_UNREADABLE', 'DOCUMENT_TAMPERED'];
const TEMPLATES = ['kyc.info.clearer_document'];
const ok: KycDecisionAction = async () => ({ error: null, done: true });
const form = (actions: Parameters<typeof KycDecisionForm>[0]['actions'], action = ok) => (
  <KycDecisionForm
    applicantId={ID}
    actions={actions}
    tiers={TIERS}
    reasons={REASONS}
    templates={TEMPLATES}
    action={action}
    verifyCode={async () => ({ kind: 'ok', token: 'tok-1' })}
  />
);

describe('KycDecisionForm (T4-01)', () => {
  it('draws exactly the decisions the API offers', () => {
    render(form(['APPROVE', 'REQUEST_INFO', 'REJECT', 'ESCALATE']));
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Approve',
      'Ask for more',
      'Reject',
      'Hand on to the MLRO',
    ]);
    cleanup();
    render(form(['APPROVE', 'REJECT']));
    expect(screen.queryByRole('button', { name: 'Hand on to the MLRO' })).toBeNull();
    expect(screen.queryByLabelText('What to ask the customer for')).toBeNull();
  });

  it('C3-04 offers no request for more when the item lists no template', () => {
    render(
      <KycDecisionForm
        applicantId={ID}
        actions={['APPROVE', 'REQUEST_INFO']}
        tiers={TIERS}
        reasons={REASONS}
        templates={[]}
        action={ok}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Ask for more' })).toBeNull();
    expect(screen.queryByLabelText('What to ask the customer for')).toBeNull();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  it('draws nothing when the API offers nothing (an item that is the MLRO’s)', () => {
    const { container } = render(form([]));
    expect(container.textContent).toBe('');
  });

  it('a rejection sends the internal reason code and the rationale', async () => {
    const seen: Record<string, FormDataEntryValue | null>[] = [];
    const action: KycDecisionAction = async (_s, f) => {
      seen.push({
        applicantId: f.get('applicantId'),
        decision: f.get('decision'),
        reasonCode: f.get('reasonCode'),
        tier: f.get('tier'),
        rationale: f.get('rationale'),
      });
      return { error: null, done: true };
    };
    const user = userEvent.setup();
    render(form(['APPROVE', 'REJECT'], action));
    await user.selectOptions(
      screen.getByLabelText('Reason (internal, never shown to the customer)'),
      'DOCUMENT_TAMPERED',
    );
    await user.type(screen.getByLabelText('Rationale'), 'Edges of the photo page differ');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Reject' }));
    });
    expect(seen).toEqual([
      {
        applicantId: ID,
        decision: 'REJECT',
        reasonCode: 'DOCUMENT_TAMPERED',
        tier: null,
        rationale: 'Edges of the photo page differ',
      },
    ]);
    expect(screen.getByRole('status').textContent).toContain('Decision saved.');
  });

  it('a 🔐 refusal asks for the code, then repeats the same decision with the token', async () => {
    const seen: (FormDataEntryValue | null)[][] = [];
    const action: KycDecisionAction = async (_s, f) => {
      seen.push([f.get('decision'), f.get('tier'), f.get('stepUpToken')]);
      return f.get('stepUpToken')
        ? { error: null, done: true }
        : { error: 'stepUp', challengeId: '0b0e8d0c-0a5c-4c58-9a2e-0f6c1f0c4d11' };
    };
    const user = userEvent.setup();
    render(form(['APPROVE', 'REJECT'], action));
    await user.selectOptions(screen.getByLabelText('Tier to give'), 'T2');
    await user.type(screen.getByLabelText('Rationale'), 'Readable on a second look');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Approve' }));
    });
    await user.type(screen.getByLabelText('6-digit code'), '123456');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Confirm' }));
    });
    expect(seen).toEqual([
      ['APPROVE', 'T2', null],
      ['APPROVE', 'T2', 'tok-1'],
    ]);
  });
});
