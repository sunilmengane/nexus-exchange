// story: C3-04 · screen: /profile/documents · One file for a task: signed upload, PUT, then the scan;
// only a clean file says "Received" (an infected one asks for another file).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskUpload } from './task-upload';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TASK = '5d0b6f0e-3c1a-4c55-9a3e-0b1a2c3d4e5f';
const DOC = '7e1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7';

const bodies: unknown[] = [];
function stubFetch(taskStatus: string) {
  const calls: string[] = [];
  bodies.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      bodies.push(init?.body);
      if (url.endsWith('/documents'))
        return Response.json(
          { documentId: DOC, upload: { url: 'https://storage.test/put', headers: {} } },
          { status: 201 },
        );
      if (url === 'https://storage.test/put') return new Response(null, { status: 200 });
      return Response.json({ task: { status: taskStatus } }, { status: 200 });
    }),
  );
  return calls;
}

async function choose() {
  render(<TaskUpload taskId={TASK} document="Proof of address" />);
  const file = new File(['fake bill'], 'bill.pdf', { type: 'application/pdf' });
  fireEvent.change(screen.getByLabelText('Choose a file: Proof of address'), {
    target: { files: [file] },
  });
  // The date on the document (BR-KYB-10: the 3-month rule is checked on it), required.
  const date = screen.getByLabelText('Date on the document');
  expect(date.getAttribute('required')).not.toBeNull();
  expect((screen.getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(date, { target: { value: '2026-12-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
}

describe('TaskUpload (C3-04)', () => {
  it('C3-04 the date on the document cannot be after today (London)', () => {
    render(<TaskUpload taskId={TASK} document="Proof of address" />);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(
      new Date(),
    );
    expect(screen.getByLabelText('Date on the document').getAttribute('max')).toBe(today);
  });

  it('C3-04 a date the API finds in the future is a message on the date field', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { code: 'DOCUMENT_REJECTED', fields: [{ path: 'file', code: 'DATED_IN_FUTURE' }] },
          { status: 422 },
        ),
      ),
    );
    await choose();
    const message = await screen.findByText("The date on the document can't be in the future.");
    const date = screen.getByLabelText('Date on the document');
    expect(date.getAttribute('aria-invalid')).toBe('true');
    expect(date.getAttribute('aria-describedby')).toContain(message.id);
    expect(screen.queryByText("We couldn't use that file. Please try another one.")).toBeNull();
  });

  it('C3-04 signs, uploads and scans the file, then says it is received', async () => {
    const calls = stubFetch('DONE');
    await choose();
    await waitFor(() => expect(screen.getByText('Received. Thank you.')).toBeTruthy());
    expect(calls).toEqual([
      `POST /api/kyc/tasks/${TASK}/documents`,
      'PUT https://storage.test/put',
      `POST /api/kyc/tasks/${TASK}/documents/${DOC}/complete`,
    ]);
    expect(refresh).toHaveBeenCalled();
    expect(JSON.parse(String(bodies[0]))).toMatchObject({ issuedOn: '2026-12-01' });
  });

  it('C3-04 a file that fails the scan asks for another one', async () => {
    stubFetch('OPEN');
    await choose();
    await waitFor(() =>
      expect(screen.getByText("We couldn't use that file. Please try another one.")).toBeTruthy(),
    );
  });
});
