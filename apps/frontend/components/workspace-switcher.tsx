import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import type { Workspace } from '../lib/types';

/**
 * Solo tiene sentido mostrarlo si hay más de un workspace — el caso común
 * (un único workspace activo) no necesita el selector (ver skill
 * ui-component: jerarquía por espaciado, sin ruido innecesario). Aparece
 * cuando el agente aisló un cambio (`gtm_create_isolated_workspace`,
 * REQUIREMENTS.md 1.4) — antes, ese workspace era invisible en Pendientes/
 * Aprobación.
 */
export function WorkspaceSwitcher({
  workspaces,
  activeWorkspaceId,
  onChange,
}: {
  workspaces: Workspace[];
  activeWorkspaceId: string | null;
  onChange: (workspaceId: string) => void;
}) {
  if (workspaces.length <= 1) return null;

  return (
    <Select value={activeWorkspaceId ?? undefined} onValueChange={onChange}>
      <SelectTrigger aria-label="Workspace" className="w-48">
        <SelectValue placeholder="Elige un workspace" />
      </SelectTrigger>
      <SelectContent>
        {workspaces.map((workspace) => (
          <SelectItem key={workspace.workspaceId} value={workspace.workspaceId}>
            {workspace.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
