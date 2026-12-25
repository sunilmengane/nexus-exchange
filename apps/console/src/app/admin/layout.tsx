// story: P13-02 · 23 §4 super admin routes (/admin) · The super admin's shell. Whether the signed-in
// person may see a page is the API's decision (platform staff, permission, AAL2); the middleware
// already requires a two-step session for every console page.
import { apiConnected } from '../../lib/api/transfers-source';
import { t } from '@nexus/i18n';
import type { ReactNode } from 'react';
import { AdminShell } from '../../components/admin/admin-shell';

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <AdminShell
      dataNote={apiConnected() ? t('admin.footer.liveData') : t('admin.footer.sampleData')}
    >
      {children}
    </AdminShell>
  );
}
