import { Suspense } from 'react';
import { AcceptInvitationPanel } from '../../components/accept-invitation-panel';
import { DesktopAcceptInvitationPanel } from '../../components/desktop-accept-invitation-panel';
import { headers } from 'next/headers';

// AcceptInvitationPanel usa `?id=` (useSearchParams) — requiere un límite de
// Suspense para poder generarse como página estática (mismo caso que
// PendingPanel en app/pending/page.tsx).
export default async function AcceptInvitationPage() {
  const userAgent = (await headers()).get('user-agent') ?? '';
  return (
    <Suspense fallback={null}>
      {userAgent.includes('Electron/') ? <DesktopAcceptInvitationPanel /> : <AcceptInvitationPanel />}
    </Suspense>
  );
}
