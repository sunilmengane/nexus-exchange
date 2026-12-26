'use client';
// story: C3-04 · screen: /profile/documents · Uploads one file for a task: the app's route asks the
// API for a signed upload (the file is checked first), the browser PUTs the file to it, then the
// app's route asks the API to scan it. A clean file completes the task; anything else asks for
// another file. The file never passes through our web server.
import { t } from '@nexus/i18n';
import { Alert, Button, Input, Label } from '@nexus/ui';
import { useRouter } from 'next/navigation';
import { useId, useState, type FormEvent } from 'react';

type State = 'idle' | 'uploading' | 'done' | 'failed';

const today = () => new Date().toISOString().slice(0, 10);

export function TaskUpload({ taskId, document }: { taskId: string; document: string }) {
  const router = useRouter();
  const inputId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [state, setState] = useState<State>('idle');

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    setState('uploading');
    try {
      const ticketRes = await fetch(`/api/kyc/tasks/${taskId}/documents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fileName: file.name,
          mime: file.type || 'application/octet-stream',
          sizeBytes: file.size,
          issuedOn: today(),
        }),
      });
      if (ticketRes.status !== 201) throw new Error('ticket');
      const ticket = (await ticketRes.json()) as {
        documentId: string;
        upload: { url: string; headers: Record<string, string> };
      };
      const put = await fetch(ticket.upload.url, {
        method: 'PUT',
        headers: ticket.upload.headers,
        body: file,
      });
      if (!put.ok) throw new Error('put');
      const done = await fetch(`/api/kyc/tasks/${taskId}/documents/${ticket.documentId}/complete`, {
        method: 'POST',
      });
      const body = done.ok ? ((await done.json()) as { task: { status: string } }) : null;
      if (body?.task.status !== 'DONE') throw new Error('scan');
      setState('done');
      router.refresh();
    } catch {
      setState('failed');
    }
  }

  if (state === 'done') {
    return (
      <Alert tone="success" className="mt-3">
        {t('kycDocs.received')}
      </Alert>
    );
  }
  return (
    <form onSubmit={upload} className="mt-3 grid gap-2">
      <Label htmlFor={inputId}>{`${t('kycDocs.file')}: ${document}`}</Label>
      <Input
        id={inputId}
        type="file"
        accept="application/pdf,image/jpeg,image/png"
        onChange={(e) => setFile(e.currentTarget.files?.[0] ?? null)}
      />
      {state === 'failed' ? <Alert tone="warning">{t('kycDocs.tryAgain')}</Alert> : null}
      <div>
        <Button type="submit" disabled={!file || state === 'uploading'}>
          {state === 'uploading' ? t('kycDocs.uploading') : t('kycDocs.upload')}
        </Button>
      </div>
    </form>
  );
}
