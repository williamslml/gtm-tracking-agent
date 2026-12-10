'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Layers, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import { DialogHeader, DialogTitle } from './ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Skeleton } from './ui/skeleton';
import { cn } from '../lib/utils';
import { api } from '../lib/api-client';
import { CONFIGURABLE_PLATFORMS, DESTINATION_PLATFORMS } from '../lib/destination-platforms';
import { EMPTY_SCOPE_DRAFT, PlatformScopeFields, describePlatformScope, draftFromScope, scopeFromDraft, type PlatformScopeDraft } from './platform-scope-fields';
import { usePlatformConsents } from '../hooks/use-platform-consents';
import { usePlatformStatus } from '../hooks/use-platform-status';
import { usePlatformSuggestions } from '../hooks/use-platform-suggestions';
import type { PlatformConsent } from '../hooks/use-platform-consents';

/**
 * Popup de **Plataformas**: acá el usuario configura sus plataformas una sola
 * vez (plataforma + ID + alias) y después el chat sólo las selecciona por
 * alias, sin volver a cargar IDs.
 *
 * Pedidos explícitos del usuario (2026-09-17):
 * - el header va pegado arriba, compacto, con su línea divisoria a todo el
 *   ancho (mismo alto que el popup de "Detalle de Validación") — nunca repite
 *   el título "Plataformas" dentro del cuerpo;
 * - el cuerpo es una lista: nombre de la plataforma + ícono de editar, y
 *   debajo el alias y el ID en una línea;
 * - el lápiz abre la vista de edición (alias, ID, cambiar plataforma o
 *   eliminar), como segunda vista del MISMO dialog — nunca un popup encima;
 * - el footer ocupa todo el ancho, con "Volver" a la izquierda y la acción
 *   principal a la derecha.
 *
 * Datos: hooks compartidos `usePlatformConsents` + `usePlatformStatus`
 * (react-query, caché 24 h, refetchInterval 1 h) — al entrar se muestra el
 * último valor conocido y se revalida en background.
 */

/** Estados que el usuario ve como "Conectado": la base existe y está publicada. */
const CONNECTED_STATES = new Set(['installed']);

/** Header y footer calcados del dialog "Detalle de Validación": el
 *  `DialogContent` trae `p-6`, el `-mx-6` cancela el padding lateral para que
 *  la línea divisoria llegue de borde a borde y el `px-6` la devuelve adentro. */
const HEADER_CLASS = '-mx-6 mb-0 border-b border-divider px-6 pb-4';
const FOOTER_CLASS = '-mx-6 -mb-6 flex items-center justify-between border-t border-divider px-6 py-4';

/** Máximo del alias de una conexión (pedido explícito del usuario,
 *  2026-09-18: "máximo el alias puede tener 10 caracteres"): es lo que se lee
 *  en la columna Alias de la tabla y en el chat, así que se limita en el
 *  propio input (además del `.max(10)` del backend). */
const ALIAS_MAX_LENGTH = 10;

/** Encabezado de la tabla de conexiones — mismo tratamiento tipográfico que
 *  el resto de las etiquetas chicas del producto (mayúsculas, tracking
 *  amplio, `muted-foreground`). */
const TH_CLASS = 'px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground';

function platformLabel(platform: string): string {
  return DESTINATION_PLATFORMS.find((item) => item.id === platform)?.label ?? platform;
}

type View = 'list' | 'add' | 'edit';

export function PartnersPanel({ propertyAlias, onBack }: { propertyAlias: string; onBack: () => void }) {
  const queryClient = useQueryClient();
  const {
    data: consentsData,
    isError: isConsentsError,
    refetch: refetchConsents,
  } = usePlatformConsents(propertyAlias);
  const { data: statusData } = usePlatformStatus(propertyAlias);

  const [view, setView] = useState<View>('list');
  const suggestions = usePlatformSuggestions(view === 'add' ? propertyAlias : null);
  const [editing, setEditing] = useState<PlatformConsent | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState('');

  // Formulario de alta.
  const [newPlatform, setNewPlatform] = useState('');
  const [newPlatformId, setNewPlatformId] = useState('');
  const [newAlias, setNewAlias] = useState('');
  const [newScope, setNewScope] = useState<PlatformScopeDraft>(EMPTY_SCOPE_DRAFT);

  // Formulario de edición.
  const [editPlatform, setEditPlatform] = useState('');
  const [editPlatformId, setEditPlatformId] = useState('');
  const [editAlias, setEditAlias] = useState('');
  const [editScope, setEditScope] = useState<PlatformScopeDraft>(EMPTY_SCOPE_DRAFT);

  // Único dato que puede bloquear el panel: sin las conexiones NO se puede
  // afirmar "no hay ninguna plataforma" (era el bug: si la query todavía no
  // tenía dato —o había fallado— se pintaba el empty state, que se lee como
  // "perdí lo que ya había cargado"). El estado real en GTM (endpoint caro) no
  // bloquea la lista: el punto de cada fila queda neutro hasta que llega.
  const consentsLoaded = consentsData !== undefined;
  const statusLoaded = statusData !== undefined;
  const error = isConsentsError ? 'No se pudieron cargar tus plataformas.' : mutationError;

  const active = useMemo(
    () => (consentsData?.consents ?? []).filter((consent) => consent.revokedAt === null),
    [consentsData]
  );
  const statuses = statusData?.platforms ?? [];

  /** `null` = todavía no sabemos (el estado real está en camino): el punto se
   *  pinta neutro, nunca rojo, para no decir "desconectado" sin dato. */
  function isConnected(consent: PlatformConsent): boolean | null {
    if (!statusLoaded) return null;
    const status = statuses.find((item) => item.platform === consent.platform);
    return status ? CONNECTED_STATES.has(status.state) : false;
  }

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ['platform-consents', propertyAlias] });
    void queryClient.invalidateQueries({ queryKey: ['platform-status', propertyAlias] });
  }

  function openEdit(consent: PlatformConsent) {
    setEditing(consent);
    setEditPlatform(consent.platform);
    setEditPlatformId(consent.platformId ?? '');
    setEditAlias((consent.alias ?? '').slice(0, ALIAS_MAX_LENGTH));
    setEditScope(draftFromScope(consent.scope));
    setMutationError('');
    setView('edit');
  }

  function closeEdit() {
    setEditing(null);
    setMutationError('');
    setView('list');
  }

  async function addConnection() {
    if (!newPlatform) return;
    setBusy('add');
    try {
      // `api.*` (no `fetch` crudo): el cliente convierte el `{error, message}`
      // del backend en un `ApiError` legible, así el aviso dice el motivo real
      // (ej. "Ya existe otra conexión de esa plataforma con el mismo ID.") y no
      // un genérico "no se pudo".
      await api.post(`/properties/${encodeURIComponent(propertyAlias)}/platform-consents`, {
        platform: newPlatform,
        platformId: newPlatformId.trim() || null,
        alias: newAlias.trim() || null,
        scope: scopeFromDraft(newScope),
      });
      setNewPlatform('');
      setNewPlatformId('');
      setNewAlias('');
      setNewScope(EMPTY_SCOPE_DRAFT);
      setView('list');
      invalidate();
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : 'No se pudo agregar la plataforma.');
    } finally {
      setBusy(null);
    }
  }

  async function saveEdit() {
    if (!editing) return;
    setBusy('edit');
    try {
      await api.patch(`/properties/${encodeURIComponent(propertyAlias)}/platform-consents/${encodeURIComponent(editing.id)}`, {
        platform: editPlatform,
        platformId: editPlatformId.trim() || null,
        alias: editAlias.trim() || null,
        scope: scopeFromDraft(editScope),
      });
      closeEdit();
      invalidate();
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : 'No se pudo guardar la plataforma.');
    } finally {
      setBusy(null);
    }
  }

  async function removeConnection(consentId: string) {
    setBusy(consentId);
    try {
      await api.delete(
        `/properties/${encodeURIComponent(propertyAlias)}/platform-consents/${encodeURIComponent(consentId)}`
      );
      closeEdit();
      invalidate();
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : 'No se pudo quitar la plataforma.');
    } finally {
      setBusy(null);
    }
  }

  // Header con el ícono de Integraciones y la línea divisoria de borde a
  // borde (pedido explícito: sin botón de atrás en el header — para volver
  // está el "Volver" del footer, igual que en "Detalle de Validación").
  const header = (
    <DialogHeader icon={Layers} variant="neutral" className={HEADER_CLASS}>
      <DialogTitle>
        {view === 'edit' ? 'Editar plataforma' : view === 'add' ? 'Agregar plataforma' : 'Plataformas'}
      </DialogTitle>
    </DialogHeader>
  );

  // Footer calcado del dialog "Detalle de Validación": "Volver" como texto
  // con su flecha a la izquierda, acción a la derecha.
  const footer = (action: ReactNode) => (
    <div className={FOOTER_CLASS}>
      <button
        type="button"
        onClick={view === 'list' ? onBack : closeEdit}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
        Volver
      </button>
      {action}
    </div>
  );

  // Sin conexiones cargadas todavía: skeleton (nunca el empty state, que
  // afirmaría que no hay ninguna). Si la consulta falló, el error con su
  // botón para reintentar — tampoco el empty state.
  if (!consentsLoaded) {
    return (
      <>
        {header}
        {isConsentsError ? (
          <div className="flex flex-col items-start gap-2 py-4" role="alert">
            <p className="text-xs text-destructive">{error}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void refetchConsents()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Reintentar
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2 py-4" role="status" aria-label="Cargando plataformas">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        )}
      </>
    );
  }

  return (
    <>
      {header}

      {error && (
        <p className="pt-3 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}

      {view === 'list' && (
        <>
          <div className="flex flex-col gap-3 py-4">
            {(consentsData?.warnings ?? []).map((warning) => (
              <p key={warning} role="status" className="rounded-md border border-warning/40 bg-warning-subtle px-3 py-2 text-xs text-warning-subtle-foreground">
                {warning}
              </p>
            ))}
            {active.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Todavía no agregaste ninguna plataforma. Agrega una para que el agente sepa a dónde enviar los
                eventos.
              </p>
            ) : (
              // Tabla de datos (pedido explícito del usuario): una columna por
              // dato en vez de la línea "alias | ID" apilada — así los IDs se
              // leen en vertical. La última columna no lleva título (solo el
              // botón de editar), con su `sr-only` para lectores de pantalla.
              <div className="overflow-hidden rounded-lg border border-border">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-divider">
                      <th scope="col" className={TH_CLASS}>
                        Plataforma
                      </th>
                      <th scope="col" className={TH_CLASS}>
                        Alias
                      </th>
                      <th scope="col" className={TH_CLASS}>
                        ID
                      </th>
                      <th scope="col" className={TH_CLASS}>
                        Dónde aplica
                      </th>
                      <th scope="col" className={cn(TH_CLASS, 'w-10')}>
                        <span className="sr-only">Acciones</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {active.map((consent) => (
                      <tr key={consent.id} className="border-b border-border last:border-b-0">
                        <td className="px-4 py-3">
                          <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
                            <span
                              className={cn(
                                'h-1.5 w-1.5 shrink-0 rounded-full',
                                isConnected(consent) === null
                                  ? 'animate-pulse bg-muted-foreground'
                                : isConnected(consent)
                                  ? 'bg-success'
                                  : 'bg-destructive'
                              )}
                              aria-hidden="true"
                            />
                            <span className="truncate">{platformLabel(consent.platform)}</span>
                          </span>
                        </td>
                        <td className="break-words px-4 py-3 text-muted-foreground">{consent.alias?.trim() || '—'}</td>
                        <td className="break-all px-4 py-3 font-mono text-xs text-muted-foreground">
                          {consent.platformId?.trim() || '—'}
                        </td>
                        <td className="break-words px-4 py-3 text-xs text-muted-foreground">{describePlatformScope(consent.scope)}</td>
                        <td className="px-4 py-3 text-right">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 shrink-0"
                            aria-label={`Editar ${platformLabel(consent.platform)}`}
                            onClick={() => openEdit(consent)}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {footer(
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setMutationError('');
                setView('add');
              }}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Agregar plataforma
            </Button>
          )}
        </>
      )}

      {view === 'add' && (
        <>
          <div className="flex flex-col gap-3 py-4">
            {suggestions.isLoading && <p className="text-xs text-muted-foreground">Buscando en la propiedad…</p>}
            {!!suggestions.data?.length && (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Encontradas en esta propiedad</span>
                <div className="flex flex-wrap gap-2">
                  {suggestions.data.map((suggestion) => (
                    <Button
                      key={`${suggestion.platform}:${suggestion.platformId}`}
                      type="button"
                      size="sm"
                      variant="outline"
                      title={suggestion.tagName}
                      onClick={() => {
                        setNewPlatform(suggestion.platform);
                        setNewPlatformId(suggestion.platformId);
                        setNewAlias(`${platformLabel(suggestion.platform)} ${suggestion.platformId}`.slice(0, ALIAS_MAX_LENGTH));
                      }}
                    >
                      {platformLabel(suggestion.platform)} · {suggestion.platformId}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="platform-new">Plataforma</Label>
              <select
                id="platform-new"
                value={newPlatform}
                onChange={(event) => setNewPlatform(event.target.value)}
                className="h-9 rounded-md border border-border bg-background px-3 text-sm"
              >
                <option value="">Elige una plataforma</option>
                {CONFIGURABLE_PLATFORMS.map((platform) => (
                  <option key={platform.id} value={platform.id}>
                    {platform.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="platform-new-id">
                {CONFIGURABLE_PLATFORMS.find((item) => item.id === newPlatform)?.idLabel ?? 'ID'}
              </Label>
              <Input
                id="platform-new-id"
                value={newPlatformId}
                onChange={(event) => setNewPlatformId(event.target.value)}
                placeholder={CONFIGURABLE_PLATFORMS.find((item) => item.id === newPlatform)?.idHint ?? 'ID de la plataforma'}
                className="h-9 text-sm"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="platform-new-alias">Alias</Label>
              <Input
                id="platform-new-alias"
                value={newAlias}
                onChange={(event) => setNewAlias(event.target.value)}
                maxLength={ALIAS_MAX_LENGTH}
                placeholder="Nombre para reconocerla en el chat"
                className="h-9 text-sm"
              />
            </div>
            <PlatformScopeFields idPrefix="platform-new" value={newScope} onChange={setNewScope} />
          </div>

          {footer(
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void addConnection()}
              disabled={!newPlatform || busy === 'add'}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Agregar
            </Button>
          )}
        </>
      )}

      {view === 'edit' && editing && (
        <>
          <div className="flex flex-col gap-3 py-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="platform-edit">Plataforma</Label>
              <select
                id="platform-edit"
                value={editPlatform}
                onChange={(event) => setEditPlatform(event.target.value)}
                className="h-9 rounded-md border border-border bg-background px-3 text-sm"
              >
                {CONFIGURABLE_PLATFORMS.map((platform) => (
                  <option key={platform.id} value={platform.id}>
                    {platform.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="platform-edit-id">
                {CONFIGURABLE_PLATFORMS.find((item) => item.id === editPlatform)?.idLabel ?? 'ID'}
              </Label>
              <Input
                id="platform-edit-id"
                value={editPlatformId}
                onChange={(event) => setEditPlatformId(event.target.value)}
                placeholder={CONFIGURABLE_PLATFORMS.find((item) => item.id === editPlatform)?.idHint ?? 'ID de la plataforma'}
                className="h-9 text-sm"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="platform-edit-alias">Alias</Label>
              <Input
                id="platform-edit-alias"
                value={editAlias}
                onChange={(event) => setEditAlias(event.target.value)}
                maxLength={ALIAS_MAX_LENGTH}
                placeholder="Nombre para reconocerla en el chat"
                className="h-9 text-sm"
              />
            </div>
            <PlatformScopeFields idPrefix="platform-edit" value={editScope} onChange={setEditScope} />
            {/* Quitar la plataforma revoca el consentimiento registrado: se confirma antes. */}
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="mt-1 self-start text-destructive hover:text-destructive"
                  disabled={busy === editing.id}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Eliminar plataforma
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader icon={AlertTriangle}>
                  <AlertDialogTitle>¿Eliminar esta plataforma?</AlertDialogTitle>
                  <AlertDialogDescription>
                    El chat deja de enviarle eventos nuevos. Para volver a usarla tendrás que agregarla otra vez.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancelar</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void removeConnection(editing.id)}>Eliminar</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>

          {footer(
            <Button type="button" variant="outline" size="sm" onClick={() => void saveEdit()} disabled={busy === 'edit'}>
              Guardar
            </Button>
          )}
        </>
      )}
    </>
  );
}
