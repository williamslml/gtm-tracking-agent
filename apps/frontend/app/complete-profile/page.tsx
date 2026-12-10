import { CompleteProfilePanel } from '../../components/complete-profile-panel';
import { DesktopCompleteProfilePanel } from '../../components/desktop-complete-profile-panel';
import { headers } from 'next/headers';

export default async function CompleteProfilePage() {
  const userAgent = (await headers()).get('user-agent') ?? '';
  return userAgent.includes('Electron/') ? <DesktopCompleteProfilePanel /> : <CompleteProfilePanel />;
}
