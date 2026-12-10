import { Suspense } from 'react';
import { HistoryPanel } from '../../components/history-panel';

// HistoryPanel usa `?properties=` (useSearchParams, vía useActiveProperties) —
// mismo caso que PendingPanel/ApprovalPanel, necesita un límite de Suspense.
export default function HistoryPage() {
  return (
    <Suspense fallback={null}>
      <HistoryPanel />
    </Suspense>
  );
}
