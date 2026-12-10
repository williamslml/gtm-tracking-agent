'use client';

/**
 * Cuenta de Google en escritorio: una sola por persona (la de su correo; en
 * pruebas, cualquiera) y un botón «Sincronizar» para volver a leer lo que puede ver.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useProperties } from '../hooks/use-properties';
import { api } from '../lib/api-client';
import { DesktopPropertyAction } from './desktop-property-action';
import { SettingsSection } from './settings-section';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Skeleton } from './ui/skeleton';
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
import { errorMessage as message } from '../lib/error-message';
import { APP_NAME } from '../lib/app-name';

type Server = 'gtm' | 'ga4';
type ConnectionState = 'connected' | 'disconnected' | 'reconnect';

export interface GoogleSnapshot {
  syncedAt: string;
  gtm: Array<{ accountId: string; name: string; containers: Array<{ containerId: string; publicId: string; name: string }> }>;
  ga4: Array<{ accountId: string; name: string; properties: Array<{ propertyId: string; name: string }> }>;
}

interface GoogleStatus {
  email: string;
  /** Modo de pruebas: se admite cualquier cuenta de Google. */
  anyAccount?: boolean;
  connections: Record<Server, ConnectionState>;
  /** Correo con el que quedó cada conexión. */
  accounts?: Partial<Record<Server, string>>;
  /** Por qué se rechazó el último intento. */
  errors?: Partial<Record<Server, string>>;
  snapshot: GoogleSnapshot | null;
}

const SERVERS: Array<{ id: Server; label: string }> = [
  { id: 'gtm', label: 'GTM' },
  { id: 'ga4', label: 'GA4' },
];

const STATE_LABEL: Record<ConnectionState, string> = {
  connected: 'Conectada',
  disconnected: 'Desconectada',
  reconnect: 'Vencida',
};

const QUERY_KEY = ['google-connection'];

const formatSyncedAt = (iso: string) => new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

type Item = { id: string; name: string; detail: string; action?: React.ReactNode };
type Group = { id: string; name: string; items: Item[] };

/** Una cuenta coincide si coincide su nombre o alguno de sus elementos. */
function filterGroups(groups: Group[], search: string): Group[] {
  const term = search.trim().toLocaleLowerCase('es');
  if (!term) return groups;
  const matches = (value: string) => value.toLocaleLowerCase('es').includes(term);
  return groups.flatMap((group) => {
    if (matches(group.name)) return [group];
    const items = group.items.filter((item) => matches(item.name) || matches(item.detail));
    return items.length ? [{ ...group, items }] : [];
  });
}

function ResourceList({ title, empty, groups }: { title: string; empty: string; groups: Group[] }) {
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {!groups.length ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {groups.map((group) => (
            <li key={group.id} className="px-4 py-3">
              <p className="break-words text-sm font-medium text-foreground">{group.name}</p>
              {!!group.items.length && (
                <ul className="mt-1 space-y-1">
                  {group.items.map((item) => (
                    <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                      <span className="break-words">{item.name}</span>
                      <span className="flex flex-wrap items-center gap-3">
                        <span className="break-all text-xs">{item.detail}</span>
                        {item.action}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function GoogleConnectionPanel() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [failures, setFailures] = useState<Array<{ server: Server; message: string }>>([]);
  const [pendingLink, setPendingLink] = useState<{ server: Server; url: string } | null>(null);
  const { data: properties = [] } = useProperties();
  // La autorización termina en el navegador: al volver a la ventana se consulta de nuevo.
  const status = useQuery({ queryKey: QUERY_KEY, queryFn: () => api.get<GoogleStatus>('/google/status'), refetchOnWindowFocus: 'always' });

  const connect = useMutation({
    mutationFn: (server: Server) => api.post<{ authorizationUrl: string | null }>('/google/connect', { server }),
    onSuccess: ({ authorizationUrl }, server) => {
      setPendingLink(authorizationUrl ? { server, url: authorizationUrl } : null);
      if (authorizationUrl) {
        window.open(authorizationUrl, '_blank', 'noopener');
        toast.info('Termina la autorización en el navegador y vuelve aquí.');
      }
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (error) => toast.error(message(error, 'No se pudo iniciar la conexión.')),
  });

  const sync = useMutation({
    mutationFn: () => api.post<{ snapshot: GoogleSnapshot; failed: Array<{ server: Server; message: string }> }>('/google/sync'),
    onSuccess: ({ failed }) => {
      setFailures(failed);
      if (!failed.length) toast.success('La lista se actualizó.');
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (error) => {
      toast.error(message(error, 'No se pudo sincronizar.'));
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });

  const disconnect = useMutation({
    mutationFn: (server: Server) => api.delete<void>(`/google/connection?server=${server}`),
    onSuccess: (_data, server) => {
      setFailures((current) => current.filter((failure) => failure.server !== server));
      setPendingLink(null);
      toast.success(`Desconectaste ${SERVERS.find((item) => item.id === server)?.label}.`);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (error) => toast.error(message(error, 'No se pudo desconectar.')),
  });

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Copiaste el enlace.');
    } catch {
      toast.error('No se pudo copiar el enlace.');
    }
  }

  if (status.isLoading) return <Skeleton className="h-48 w-full" />;
  if (status.isError || !status.data) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">No se pudo consultar tu conexión con Google.</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void status.refetch()}>
          Reintentar
        </Button>
      </div>
    );
  }

  const { email, anyAccount, connections, accounts, errors, snapshot } = status.data;
  const anyConnected = SERVERS.some((server) => connections[server.id] === 'connected');

  const gtmGroups: Group[] = (snapshot?.gtm ?? []).map((account) => ({
    id: account.accountId,
    name: account.name,
    items: account.containers.map((container) => ({
      id: container.containerId,
      name: container.name,
      detail: container.publicId,
      action: <DesktopPropertyAction container={{ ...container, accountId: account.accountId }} properties={properties} />,
    })),
  }));
  const ga4Groups: Group[] = (snapshot?.ga4 ?? []).map((account) => ({
    id: account.accountId,
    name: account.name,
    items: account.properties.map((property) => ({ id: property.propertyId, name: property.name, detail: property.propertyId })),
  }));

  return (
    <div className="space-y-12">
      <SettingsSection
        title="Cuenta de Google"
        description={
          anyAccount
            ? `Modo de pruebas: puedes autorizar con cualquier cuenta de Google. En la versión final solo se admite ${email}.`
            : `Se usa la cuenta de ${email}, el correo con el que creaste tu cuenta.`
        }
      >
        <div className="space-y-4">
          {SERVERS.map((server) => (
            <div key={server.id} className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-foreground">{server.label}</span>
                <Badge variant={connections[server.id] === 'connected' ? 'success' : connections[server.id] === 'reconnect' ? 'warning' : 'default'}>{STATE_LABEL[connections[server.id]]}</Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {connections[server.id] !== 'connected' && (
                  <Button type="button" size="sm" variant="outline" aria-label={`${connections[server.id] === 'reconnect' ? 'Reconectar' : 'Conectar'} ${server.label}`} disabled={connect.isPending} onClick={() => connect.mutate(server.id)}>
                    Conectar
                  </Button>
                )}
                {connections[server.id] !== 'disconnected' && (
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button type="button" size="sm" variant="ghost" disabled={disconnect.isPending} aria-label={`Desconectar ${server.label}`}>
                        Desconectar
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>¿Desconectar {server.label}?</AlertDialogTitle>
                        <AlertDialogDescription>
                          {APP_NAME} borrará el acceso guardado a {server.label} y lo que sincronizó de ahí. La otra conexión no cambia. El
                          permiso en Google se retira desde la configuración de tu cuenta.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancelar</AlertDialogCancel>
                        <AlertDialogAction onClick={() => disconnect.mutate(server.id)}>Desconectar</AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}
              </div>
              {errors?.[server.id] && connections[server.id] !== 'connected' && (
                <p role="alert" className="w-full break-words text-sm text-destructive">
                  {errors[server.id]}
                </p>
              )}
              {pendingLink?.server === server.id && connections[server.id] !== 'connected' && (
                <div className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-border bg-muted p-3">
                  <p className="text-xs text-muted-foreground">
                    ¿Google no te dejó elegir la cuenta? Copia el enlace y ábrelo en una ventana de incógnito.
                  </p>
                  <Button type="button" size="sm" variant="outline" onClick={() => void copyLink(pendingLink.url)}>
                    Copiar enlace
                  </Button>
                </div>
              )}
              {connections[server.id] === 'connected' && accounts?.[server.id] && (
                <p className="w-full break-all text-xs text-muted-foreground">Cuenta: {accounts[server.id]}</p>
              )}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            La conexión pasa por Stape, un servicio externo que guarda el acceso a tu cuenta de Google.
          </p>
        </div>
      </SettingsSection>

      <SettingsSection title="Cuentas y propiedades" description="Lo que tu cuenta de Google puede ver. Se actualiza solo cuando lo pides.">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              {snapshot ? `Última sincronización: ${formatSyncedAt(snapshot.syncedAt)}` : 'Todavía no sincronizaste.'}
            </p>
            <Button type="button" size="sm" disabled={!anyConnected || sync.isPending} onClick={() => sync.mutate()}>
              {sync.isPending ? 'Sincronizando…' : 'Sincronizar'}
            </Button>
          </div>

          {failures.map((failure) => (
            <p key={failure.server} role="alert" className="text-sm text-destructive">
              {`${SERVERS.find((server) => server.id === failure.server)?.label}: ${failure.message}`}
            </p>
          ))}

          {snapshot && (
            <>
              <Input
                aria-label="Buscar cuentas, contenedores o propiedades"
                placeholder="Buscar"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <ResourceList title="GTM" empty="No hay resultados en GTM." groups={filterGroups(gtmGroups, search)} />
              <ResourceList title="GA4" empty="No hay resultados en GA4." groups={filterGroups(ga4Groups, search)} />
            </>
          )}

          <details className="rounded-lg border border-border p-4 text-sm">
            <summary className="cursor-pointer font-medium text-foreground">¿No encuentras tu cuenta?</summary>
            <div className="mt-2 space-y-2 text-muted-foreground">
              <p>
                Pide a quien administra la cuenta que dé acceso a {anyAccount ? 'la cuenta con la que autorizaste' : email} y luego haz clic
                en «Sincronizar».
              </p>
              <p className="flex flex-wrap gap-4">
                <a className="underline underline-offset-4" href="https://tagmanager.google.com/" target="_blank" rel="noreferrer">
                  Abrir GTM
                </a>
                <a className="underline underline-offset-4" href="https://analytics.google.com/" target="_blank" rel="noreferrer">
                  Abrir GA4
                </a>
              </p>
            </div>
          </details>
        </div>
      </SettingsSection>
    </div>
  );
}
