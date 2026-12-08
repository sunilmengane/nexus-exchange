// story: C8-02 · 12 §6 · The mock card acquirer's 3-D Secure page (dev only): the tester chooses what
// the bank would do; the mock sends its signed webhook and the browser goes back to ?return=.
// With a live acquirer the bank's own page is used and this one is never reached (the API
// registers its mock endpoint only with the mock acquirer).
import { t } from '@nexus/i18n';
import { Card, PageHeader } from '@nexus/ui';
import { MockChallenge } from '../../../../components/pay/mock-challenge';

export const dynamic = 'force-dynamic';

export default async function MockCardChallengePage({
  searchParams,
}: {
  searchParams: Promise<{ reference?: string; return?: string }>;
}) {
  const { reference, return: back } = await searchParams;
  // Only a path on this site may be returned to (no open redirect).
  let returnPath = '/transfers';
  try {
    const url = new URL(back ?? '', 'http://local.invalid');
    if (url.pathname.startsWith('/')) returnPath = url.pathname + url.search;
  } catch {
    /* keep the default */
  }
  return (
    <>
      <PageHeader title={t('card.challenge.title')} description={t('card.challenge.body')} />
      <Card className="max-w-[480px]">
        <MockChallenge reference={reference ?? ''} returnPath={returnPath} />
      </Card>
    </>
  );
}
