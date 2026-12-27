'use client';
// story: T4-01 · rule 11 (document view with reason + watermark) · WCAG 2.2 AA · Opens one ID image
// in the watermarked viewer: the reviewer writes why, the API logs the view (document.access_log and
// audit) and gives a link that works for one minute. The watermark id is shown with the image.
import { t } from '@nexus/i18n';
import { Alert, Button, FieldHint, Input, Label } from '@nexus/ui';
import { useId, useState } from 'react';

export interface ShownDocument {
  url: string;
  watermarkId: string;
}
export type OpenDocument = (documentId: string, reason: string) => Promise<ShownDocument | null>;

export function KycDocumentView({
  documentId,
  label,
  open,
}: {
  documentId: string;
  label: string;
  open: OpenDocument;
}) {
  const id = useId();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<ShownDocument | null>(null);
  const [failed, setFailed] = useState(false);
  if (shown) {
    return (
      <figure className="grid gap-1">
        {/* The image itself carries no text; the watermark id below identifies this viewing. */}
        <img src={shown.url} alt={label} className="border-border max-h-80 rounded-md border" />
        <figcaption className="text-muted-foreground text-xs">
          {t('console.kyc.document.watermark', { id: shown.watermarkId })}
        </figcaption>
      </figure>
    );
  }
  return (
    <form
      className="grid gap-1"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setFailed(false);
        const out = await open(documentId, reason).catch(() => null);
        setBusy(false);
        if (out) setShown(out);
        else setFailed(true);
      }}
    >
      <Label htmlFor={`${id}-reason`}>{t('console.kyc.document.reason')}</Label>
      <Input
        id={`${id}-reason`}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        required
        minLength={5}
        maxLength={500}
        autoComplete="off"
        aria-describedby={`${id}-hint`}
      />
      <FieldHint id={`${id}-hint`}>{t('console.kyc.document.hint')}</FieldHint>
      {failed ? <Alert tone="danger">{t('console.kyc.document.error')}</Alert> : null}
      <div>
        <Button type="submit" variant="outline" size="sm" disabled={busy}>
          {t('console.kyc.document.open', { label })}
        </Button>
      </div>
    </form>
  );
}
