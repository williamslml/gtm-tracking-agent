import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';

/**
 * Valor especial de `selected`/`onChange` para "ver todas las propiedades
 * activas a la vez" en Pendientes/Aprobación — cada tabla fusiona las filas
 * de las propiedades activas (máximo 2, `workspace-picker.tsx`), cada fila
 * con su propiedad indicada. Es solo lectura: publicar/ejecutar QA siguen
 * siendo una acción real de GTM por-propiedad, nunca fusionable en un click.
 */
import { ALL_PROPERTIES } from '../lib/approval-scope';

export { ALL_PROPERTIES };

/**
 * Switcher para elegir CUÁL de las propiedades activas se está viendo en
 * Pendientes/Aprobación/Historial — acotado solo a las marcadas activas en
 * el sidebar (`workspace-picker.tsx`), nunca la lista completa de
 * propiedades conectadas. Mismo criterio que `workspace-switcher.tsx`: con 1
 * sola no tiene sentido mostrarlo. Con 2+ activas, "Todos" fusiona la vista
 * (ver `ALL_PROPERTIES`) — cada consumidor decide si soporta ese modo.
 */
export function ActivePropertySwitcher({
  activeAliases,
  selected,
  onChange,
  allowAll = false,
}: {
  activeAliases: string[];
  selected: string;
  onChange: (alias: string) => void;
  allowAll?: boolean;
}) {
  if (activeAliases.length <= 1) return null;

  return (
    <Select value={selected} onValueChange={onChange}>
      <SelectTrigger aria-label="Propiedad" className="w-44">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {allowAll && <SelectItem value={ALL_PROPERTIES}>Todos</SelectItem>}
        {activeAliases.map((alias) => (
          <SelectItem key={alias} value={alias}>
            {alias}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
