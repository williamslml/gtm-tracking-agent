import { Suspense } from 'react';
import { ResetPasswordPanel } from '../../components/reset-password-panel';

// ResetPasswordPanel usa `?token=` (useSearchParams) — requiere un límite de
// Suspense para poder generarse como página estática (mismo caso que
// PendingPanel en app/pending/page.tsx).
export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetPasswordPanel />
    </Suspense>
  );
}
