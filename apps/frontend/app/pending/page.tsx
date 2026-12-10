import { Suspense } from 'react';
import { PendingPanel } from '../../components/pending-panel';

// PendingPanel usa `?properties=` (useSearchParams, vía useActiveProperties) —
// requiere un límite de Suspense para poder generarse como página estática
// con bailout a client-side rendering (mismo caso que WorkspacePicker en
// app-shell.tsx).
export default function PendingPage() {
  return (
    <Suspense fallback={null}>
      <PendingPanel />
    </Suspense>
  );
}
