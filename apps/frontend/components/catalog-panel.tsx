'use client';

import { useEffect, useMemo, useState } from 'react';
import { createColumnHelper, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { toast } from 'sonner';
import { downloadFile } from '../lib/backend-fetch';
import { AlertTriangle, CalendarClock, Download, FileSpreadsheet, FileText, FolderSync, RefreshCw, Search, SearchX, Wrench } from 'lucide-react';
import { useQueries } from '@tanstack/react-query';
import { useCatalog, useExportCatalog } from '../hooks/use-catalog';
import { useCatalogHealthSummary, useCorrectEvents, useValidateEvents } from '../hooks/use-catalog-validation';
import { api } from '../lib/api-client';
import { EVENT_STATUS_LABEL, EVENT_STATUS_OPTIONS, lastValidationLabel } from '../lib/event-status';
import { EventStatusBadge } from './event-status-badge';
import { PropertyValidationFrequency } from './validation-frequency-setting';
import { Checkbox } from './ui/checkbox';
import { useFolderSync } from '../hooks/use-folder-sync';
import { useProperties } from '../hooks/use-properties';
import { useDemoMode } from '../hooks/use-demo-mode';
import { CATALOG_STATUS_BADGE_VARIANT, CATALOG_STATUS_LABEL } from '../lib/catalog-status';
import { formatDate } from '../lib/catalog-format';
import { downloadCatalogAsCsv, downloadCatalogAsXlsx } from '../lib/catalog-export';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { ListSkeleton, PageContainer, PageHeader, TableFrame } from './page-layout';
import { ErrorState } from './error-state';
import { EmptyState } from './empty-state';
import { CatalogDetailDialog } from './catalog-detail-dialog';
import { DateRangeFilter } from './date-range-filter';
import { FolderSyncDialog } from './folder-sync-dialog';
import type { CatalogExportFormat, CatalogFilters, CatalogRow, EventStatus, FolderSyncResult, PropertyRole } from '../lib/types';

// Los eventos en vivo se filtran por su estado de una palabra (validación en
// vivo + Monitoreo, ver lib/event-status.ts); los que salieron de la versión
// en vivo por un rollback, por «Revertido» (status `rolled_back`).
const ROLLED_BACK_VALUE = 'rolled_back';
/** Cuántos eventos se pueden corregir juntos en un mismo chat (igual que el backend). */
const MAX_EVENTS_PER_CORRECTION = 10;
const EDITOR_ROLES: PropertyRole[] = ['editor', 'approver', 'admin'];
// Radix Select no admite un Item con value="" — este sentinel representa "sin filtro".
const ALL_VALUE = '__all__';
// No es un CatalogStatus real — filtra por "algún parámetro sin description", no por la columna status.
const MISSING_DESCRIPTION_VALUE = '__missing_description__';

const EXPORT_FORMATS: { format: CatalogExportFormat; label: string; icon: typeof FileSpreadsheet }[] = [
  { format: 'xlsx', label: '.xlsx', icon: FileSpreadsheet },
  { format: 'csv', label: '.csv', icon: FileText },
];

const columnHelper = createColumnHelper<CatalogRow>();

// Solo lo esencial en la tabla — el resto (tag/trigger/condición/parámetros técnicos)
// vive en "Ver detalle" (catalog-detail-dialog.tsx), para que la tabla no se sienta
// como un volcado técnico de GTM.
const baseColumns = [
  columnHelper.accessor('eventName', {
    header: 'Evento',
    // `span` y no `div`: la celda va dentro del botón que abre el detalle.
    cell: (info) => (
      <span className="flex flex-col gap-0.5">
        <span className="font-medium">{info.getValue()}</span>
        <span className="text-xs text-muted-foreground">
          {info.row.original.tagName} · {info.row.original.triggerName}
        </span>
      </span>
    ),
  }),
  columnHelper.accessor('status', {
    header: 'Estado',
    cell: (info) => {
      const { health } = info.row.original;
      if (info.getValue() !== 'active' || !health) {
        return (
          <Badge variant={CATALOG_STATUS_BADGE_VARIANT[info.getValue()]} className="min-w-20 justify-center">
            {CATALOG_STATUS_LABEL[info.getValue()]}
          </Badge>
        );
      }
      return (
        <div className="flex flex-col items-start gap-1">
          <EventStatusBadge status={health.status} />
          <span className="text-xs text-muted-foreground">{lastValidationLabel(health)}</span>
          {health.possibleFalseAlarm && <span className="text-xs text-muted-foreground">Posible falsa alarma</span>}
        </div>
      );
    },
  }),
  columnHelper.accessor('propertyAlias', { header: 'Propiedad', cell: (info) => info.getValue() }),
  columnHelper.accessor((row) => formatDate(row.publishedAt), {
    id: 'publishedAt',
    header: 'Publicado',
    cell: (info) => info.getValue(),
  }),
];

export function CatalogPanel() {
  const { data: properties } = useProperties();
  const [propertyAlias, setPropertyAlias] = useState('');
  const [status, setStatus] = useState('');
  const [sinceDate, setSinceDate] = useState('');
  const [untilDate, setUntilDate] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [selectedRow, setSelectedRow] = useState<CatalogRow | null>(null);
  const [isExportingLocally, setIsExportingLocally] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [syncResult, setSyncResult] = useState<FolderSyncResult | null>(null);
  const [syncDialogOpen, setSyncDialogOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [frequencyOpen, setFrequencyOpen] = useState(false);
  const validateEvents = useValidateEvents();
  const correctEvents = useCorrectEvents();
  const healthSummary = useCatalogHealthSummary();

  // Enlace del correo de aviso (`/catalog?properties=<alias>&event=<id>`): abre ese evento.
  const [linkedEventId, setLinkedEventId] = useState<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const event = params.get('event');
    const linkedProperty = params.get('properties')?.split(',')[0];
    if (event) setLinkedEventId(event);
    if (event && linkedProperty) setPropertyAlias(linkedProperty);
  }, []);

  // Búsqueda con debounce — evita un fetch por tecla (REQUIREMENTS.md "⑤": "búsqueda por nombre").
  useEffect(() => {
    const timeout = setTimeout(() => setSearch(searchInput), 300);
    return () => clearTimeout(timeout);
  }, [searchInput]);

  const filters: CatalogFilters = useMemo(
    () => ({
      propertyAlias: propertyAlias || undefined,
      status: status === ROLLED_BACK_VALUE ? 'rolled_back' : undefined,
      health: (EVENT_STATUS_OPTIONS as string[]).includes(status) ? (status as EventStatus) : undefined,
      missingDescription: status === MISSING_DESCRIPTION_VALUE || undefined,
      sinceDate: sinceDate || undefined,
      untilDate: untilDate || undefined,
      search: search || undefined,
    }),
    [propertyAlias, status, sinceDate, untilDate, search]
  );

  const { data: rows, isLoading, isError, error, refetch } = useCatalog(filters);
  const exportCatalog = useExportCatalog();
  const folderSync = useFolderSync(propertyAlias);
  const { isDemoMode } = useDemoMode();

  /** "Sincronizar" solo tiene sentido sobre UNA propiedad — cada contenedor de GTM tiene su propia carpeta del agente. */
  function handleSync() {
    folderSync.mutate(undefined, {
      onSuccess: (result) => {
        setSyncResult(result);
        setSyncDialogOpen(true);
      },
      onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo sincronizar.'),
    });
  }

  useEffect(() => {
    if (!linkedEventId || !rows) return;
    const linked = rows.find((candidate) => candidate.id === linkedEventId);
    if (linked) setSelectedRow(linked);
    setLinkedEventId(null);
  }, [linkedEventId, rows]);

  // Quién puede validar o corregir en cada propiedad visible: el backend lo
  // exige igual, esto solo evita ofrecer botones que van a fallar.
  const visibleAliases = useMemo(() => [...new Set((rows ?? []).map((row) => row.propertyAlias))], [rows]);
  const roleQueries = useQueries({
    queries: visibleAliases.map((alias) => ({
      queryKey: ['my-property-role', alias],
      queryFn: () => api.get<{ role: PropertyRole | null }>(`/properties/${alias}/my-role`),
      enabled: !isDemoMode,
    })),
  });
  const roleSignature = roleQueries.map((query) => query.data?.role ?? '').join(',');
  const editableAliases = useMemo(() => {
    const roles = roleSignature.split(',');
    return new Set(
      visibleAliases.filter((alias, index) => isDemoMode || EDITOR_ROLES.includes(roles[index] as PropertyRole))
    );
  }, [visibleAliases, isDemoMode, roleSignature]);

  const selectableRows = useMemo(
    () => (rows ?? []).filter((row) => row.status === 'active' && row.health && editableAliases.has(row.propertyAlias)),
    [rows, editableAliases]
  );
  // La selección ignora filas que ya no están a la vista.
  const selectedRows = selectableRows.filter((row) => selectedIds.has(row.id));
  const selectedProperties = new Set(selectedRows.map((row) => row.propertyAlias));

  function toggleSelected(id: string, checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function validateRows(targets: CatalogRow[]) {
    validateEvents.mutate(targets, {
      onSuccess: (result) => {
        setSelectedIds(new Set());
        toast.success(
          result.queued === 0
            ? 'Esos eventos ya estaban en cola.'
            : result.queued === 1
              ? 'La validación quedó en cola.'
              : `${result.queued} validaciones quedaron en cola.`
        );
      },
      onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo validar.'),
    });
  }

  function correctRows(targets: CatalogRow[]) {
    const alias = targets[0]?.propertyAlias;
    if (!alias) return;
    correctEvents.mutate(
      { propertyAlias: alias, ids: targets.map((row) => row.id) },
      { onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo abrir la corrección.') }
    );
  }

  const allSelected = selectableRows.length > 0 && selectedRows.length === selectableRows.length;
  const columns = [
    columnHelper.display({
      id: 'select',
      header: () => (
        <Checkbox
          aria-label="Elegir todos los eventos"
          checked={allSelected ? true : selectedRows.length > 0 ? 'indeterminate' : false}
          disabled={selectableRows.length === 0}
          onCheckedChange={(checked) => setSelectedIds(checked === true ? new Set(selectableRows.map((row) => row.id)) : new Set())}
        />
      ),
      cell: (info) => {
        const row = info.row.original;
        if (!selectableRows.some((candidate) => candidate.id === row.id)) return null;
        return (
          <Checkbox
            aria-label={`Elegir ${row.eventName}`}
            checked={selectedIds.has(row.id)}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            onCheckedChange={(checked) => toggleSelected(row.id, checked === true)}
          />
        );
      },
    }),
    ...baseColumns,
    columnHelper.display({
      id: 'actions',
      header: () => <span className="sr-only">Acciones</span>,
      cell: (info) => {
        const row = info.row.original;
        if (row.status !== 'active' || !row.health || !editableAliases.has(row.propertyAlias)) return null;
        return (
          <div className="flex justify-end gap-1" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={row.health.queued || validateEvents.isPending}
              onClick={() => validateRows([row])}
              aria-label={`Volver a validar ${row.eventName}`}
            >
              <RefreshCw className={row.health.queued ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} aria-hidden="true" />
              {row.health.queued ? 'Validando…' : 'Volver a validar'}
            </Button>
            {row.health.status !== 'pendiente' && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={correctEvents.isPending}
                onClick={() => correctRows([row])}
                aria-label={`Corregir ${row.eventName}`}
              >
                <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                Corregir
              </Button>
            )}
          </div>
        );
      },
    }),
  ];

  const table = useReactTable({ data: rows ?? [], columns, getCoreRowModel: getCoreRowModel() });
  const failedCount = healthSummary.data?.failed ?? 0;
  const correctDisabledReason =
    selectedProperties.size > 1
      ? 'Elige eventos de una sola propiedad para corregirlos juntos.'
      : selectedRows.length > MAX_EVENTS_PER_CORRECTION
        ? `Puedes corregir hasta ${MAX_EVENTS_PER_CORRECTION} eventos en un mismo chat.`
        : null;

  /**
   * En Sandbox no hay backend real al que pedirle el archivo — se arma en
   * el browser con las mismas filas ya filtradas que se están mostrando
   * (lib/catalog-export.ts), en vez de deshabilitar el botón.
   */
  async function handleExport(format: CatalogExportFormat) {
    setExportMenuOpen(false);
    if (isDemoMode) {
      setIsExportingLocally(true);
      try {
        if (format === 'xlsx') await downloadCatalogAsXlsx(rows ?? [], filters.propertyAlias);
        else downloadCatalogAsCsv(rows ?? [], filters.propertyAlias);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'No se pudo exportar.');
      } finally {
        setIsExportingLocally(false);
      }
      return;
    }

    exportCatalog.mutate(
      { ...filters, format },
      {
        onSuccess: (result) => {
          void downloadFile(result.fileUrl).catch(() => toast.error('No se pudo descargar el archivo.'));
        },
        onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo exportar.'),
      }
    );
  }

  return (
    <PageContainer id="catalog-panel" testId="catalog-panel">
      <PageHeader
        title="Catálogo de eventos"
        actions={
          <>
            <Popover open={frequencyOpen} onOpenChange={setFrequencyOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 shrink-0"
                  disabled={!propertyAlias || isDemoMode}
                  title={propertyAlias ? undefined : 'Elige una propiedad para configurar su validación automática'}
                >
                  <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                  Validación automática
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-72" align="end">
                {propertyAlias && (
                  <div className="flex flex-col gap-2">
                    <p className="text-sm font-medium">Validar {propertyAlias} en el sitio</p>
                    <PropertyValidationFrequency propertyAlias={propertyAlias} canEdit={editableAliases.has(propertyAlias)} />
                  </div>
                )}
              </PopoverContent>
            </Popover>

            <Button
              variant="outline"
              size="sm"
              className="h-9 shrink-0"
              disabled={!propertyAlias || folderSync.isPending}
              title={propertyAlias ? undefined : 'Elige una propiedad para sincronizar'}
              onClick={handleSync}
            >
              {folderSync.isPending ? (
                <FolderSync className="h-3.5 w-3.5 animate-pulse" aria-hidden="true" />
              ) : (
                <FolderSync className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Sincronizar
            </Button>

            <Popover open={exportMenuOpen} onOpenChange={setExportMenuOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 shrink-0"
                  disabled={exportCatalog.isPending || isExportingLocally}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Exportar
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-40 p-1" align="end">
                {EXPORT_FORMATS.map(({ format, label, icon: Icon }) => (
                  <button
                    key={format}
                    type="button"
                    onClick={() => handleExport(format)}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-muted"
                  >
                    <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                    {label}
                  </button>
                ))}
              </PopoverContent>
            </Popover>
          </>
        }
      />

      {/* Filtros en grilla: 1 columna en mobile, 2 en sm y 4 en lg (antes, una sola fila con todos del mismo ancho que se rompía en pantallas angostas). */}
      <div
        role="toolbar"
        aria-label="Filtros"
        className="grid grid-cols-1 gap-2 rounded-xl border border-border bg-card p-3 shadow-sm sm:grid-cols-2 lg:grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,1.4fr)]"
      >
        <Select
          value={propertyAlias || ALL_VALUE}
          onValueChange={(value) => setPropertyAlias(value === ALL_VALUE ? '' : value)}
        >
          <SelectTrigger aria-label="Filtrar por propiedad" className="w-full min-w-0">
            <SelectValue className="max-w-full truncate" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_VALUE} className="justify-center pl-2 text-center">
              Todas las propiedades
            </SelectItem>
            {properties?.map((property) => (
              <SelectItem key={property.alias} value={property.alias} className="justify-center pl-2 text-center">
                {property.alias}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={status || ALL_VALUE} onValueChange={(value) => setStatus(value === ALL_VALUE ? '' : value)}>
          <SelectTrigger aria-label="Filtrar por estado" className="w-full min-w-0">
            <SelectValue className="max-w-full truncate" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_VALUE} className="justify-center pl-2 text-center">
              Todos los estados
            </SelectItem>
            {EVENT_STATUS_OPTIONS.map((option) => (
              <SelectItem key={option} value={option} className="justify-center pl-2 text-center">
                {EVENT_STATUS_LABEL[option]}
              </SelectItem>
            ))}
            <SelectItem value={ROLLED_BACK_VALUE} className="justify-center pl-2 text-center">
              Revertidos
            </SelectItem>
            <SelectItem value={MISSING_DESCRIPTION_VALUE} className="justify-center pl-2 text-center">
              Incompleto
            </SelectItem>
          </SelectContent>
        </Select>
        <DateRangeFilter
          sinceDate={sinceDate}
          untilDate={untilDate}
          onChange={({ sinceDate, untilDate }) => {
            setSinceDate(sinceDate);
            setUntilDate(untilDate);
          }}
          className="w-full min-w-0"
        />
        <div className="relative min-w-0 sm:col-span-2 lg:col-span-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            placeholder="Buscar por evento…"
            aria-label="Buscar por evento"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            className="w-full pl-9"
          />
        </div>

      </div>

      {failedCount > 0 && status !== 'fallido' && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-destructive-subtle p-3 text-sm text-destructive-subtle-foreground"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {failedCount === 1
              ? 'Un evento publicado falló en la última validación.'
              : `${failedCount} eventos publicados fallaron en la última validación.`}
          </span>
          <Button type="button" size="sm" variant="outline" onClick={() => setStatus('fallido')}>
            Ver fallidos
          </Button>
        </div>
      )}

      {selectedRows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3 text-sm shadow-sm">
          <span className="mr-auto font-medium">
            {selectedRows.length === 1 ? '1 evento elegido' : `${selectedRows.length} eventos elegidos`}
          </span>
          <Button type="button" size="sm" variant="outline" disabled={validateEvents.isPending} onClick={() => validateRows(selectedRows)}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Volver a validar
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={correctEvents.isPending || correctDisabledReason !== null}
            title={correctDisabledReason ?? undefined}
            onClick={() => correctRows(selectedRows)}
          >
            <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
            Corregir
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>
            Quitar selección
          </Button>
          {correctDisabledReason && <p className="w-full text-xs text-muted-foreground">{correctDisabledReason}</p>}
        </div>
      )}

      {isLoading && (
        <ListSkeleton rows={3} />
      )}

      {isError && (
        <ErrorState
          message={error instanceof Error ? error.message : 'No se pudo cargar el catálogo.'}
          onRetry={() => refetch()}
        />
      )}

      {!isLoading && !isError && rows?.length === 0 && (
        <EmptyState icon={SearchX} message="No hay eventos que coincidan con estos filtros." />
      )}

      {!isLoading && !isError && rows && rows.length > 0 && (
        <TableFrame>
          <table className="w-full text-left text-sm">
            <thead className="bg-muted/50 text-muted-foreground">
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <th key={header.id} className="px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {flexRender(header.column.columnDef.header, header.getContext())}
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.map((row) => (
                // La fila no es un control: tiene su casilla y sus botones, y un
                // control dentro de otro no se puede usar con teclado. Abrir el
                // detalle es el botón del nombre del evento; el clic en el resto de
                // la fila es un atajo de mouse (casilla y acciones frenan la propagación).
                <tr
                  key={row.id}
                  onClick={() => setSelectedRow(row.original)}
                  className="cursor-pointer border-t border-border transition-colors hover:bg-muted/50"
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="px-4 py-3">
                      {cell.column.id === 'eventName' ? (
                        <button
                          type="button"
                          aria-label={`Ver detalle de ${row.original.eventName}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            setSelectedRow(row.original);
                          }}
                          className="rounded-sm text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </button>
                      ) : (
                        flexRender(cell.column.columnDef.cell, cell.getContext())
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      )}

      {/* La fila se toma de los datos vivos: tras editar una descripción el diálogo muestra la nueva. */}
      <CatalogDetailDialog
        row={selectedRow ? ((rows ?? []).find((row) => row.id === selectedRow.id) ?? selectedRow) : null}
        onOpenChange={(open) => !open && setSelectedRow(null)} />
      <FolderSyncDialog
        open={syncDialogOpen}
        onOpenChange={setSyncDialogOpen}
        propertyAlias={propertyAlias}
        result={syncResult}
      />
    </PageContainer>
  );
}
