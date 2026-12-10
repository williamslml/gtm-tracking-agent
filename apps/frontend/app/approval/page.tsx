import { Suspense } from 'react';
import { ApprovalPanel } from '../../components/approval-panel';

// ApprovalPanel usa `?properties=` (useSearchParams, vía useActiveProperties) —
// mismo caso que PendingPanel, necesita un límite de Suspense.
export default function ApprovalPage() {
  return (
    <Suspense fallback={null}>
      <ApprovalPanel />
    </Suspense>
  );
}
