// story: C2-06 · screen: /profile/security (23 route map; no mockup, built from the design system)
// 11 §3.2 GET/DELETE /me/sessions · BR-SE-01 · The devices the customer is logged in on, which one is
// this one, ending one (only where the API's actions allow it) and logging out everywhere.
import { formatDateTime, t } from '@nexus/i18n';
import { Badge, Button, Card, CardDescription, CardHeader, CardTitle, PageHeader } from '@nexus/ui';
import { Monitor, Smartphone, Tablet, MonitorSmartphone } from 'lucide-react';
import type { Metadata } from 'next';
import { listSessions, type CustomerSession } from '../../../../lib/api/sessions-source';
import { endAllSessions, endSession } from './actions';

export const metadata: Metadata = { title: t('security.title') };
export const dynamic = 'force-dynamic';

const ICONS = {
  DESKTOP: Monitor,
  MOBILE: Smartphone,
  TABLET: Tablet,
  UNKNOWN: MonitorSmartphone,
} as const;

function deviceName({ browser, os }: CustomerSession): string {
  if (browser && os) return t('security.session.device', { browser, os });
  return browser ?? os ?? t('security.session.unknown');
}

export default async function SecurityPage() {
  const { idleTimeoutMinutes, data } = await listSessions();
  return (
    <>
      <PageHeader title={t('security.title')} description={t('security.description')} />
      <div className="grid gap-4">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>{t('security.sessions.title')}</CardTitle>
              <CardDescription>
                {t('security.sessions.idle', { minutes: String(idleTimeoutMinutes) })}
              </CardDescription>
            </div>
          </CardHeader>
          <ul className="divide-border divide-y">
            {data.map((session) => {
              const Icon = ICONS[session.deviceType];
              const name = deviceName(session);
              return (
                <li key={session.id} className="flex items-center gap-3 py-3">
                  <Icon className="text-muted-foreground size-5 shrink-0" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-semibold">
                      {name}
                      {session.current ? (
                        <Badge tone="success">{t('security.session.current')}</Badge>
                      ) : null}
                    </p>
                    <p className="text-muted-foreground text-sm">
                      {t('security.session.meta', {
                        created: formatDateTime(session.createdAt),
                        active: formatDateTime(session.lastActiveAt),
                      })}
                    </p>
                  </div>
                  {session.actions.includes('END') ? (
                    <form action={endSession}>
                      <input type="hidden" name="id" value={session.id} />
                      <Button
                        type="submit"
                        variant="outline"
                        size="sm"
                        aria-label={t('security.session.endLabel', { device: name })}
                      >
                        {t('security.session.end')}
                      </Button>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Card>
        <Card>
          <CardHeader>
            <div>
              <CardTitle>{t('security.endAll.title')}</CardTitle>
              <CardDescription>{t('security.endAll.body')}</CardDescription>
            </div>
          </CardHeader>
          <form action={endAllSessions}>
            <Button type="submit" variant="destructive">
              {t('security.endAll.button')}
            </Button>
          </form>
        </Card>
      </div>
    </>
  );
}
