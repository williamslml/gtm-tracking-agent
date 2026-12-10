'use client';

/**
 * «¿Qué hace este contenedor?»: roles (constructor, tracking, los dos o
 * ninguno), alcance (todo el dominio, un subdominio o algunas rutas) y de qué
 * constructores recibe eventos. Se usa al agregar un contenedor (prellenado
 * con la detección) y en el detalle de la propiedad. La detección solo
 * sugiere: nada se guarda hasta que la persona confirma, y lo que está en el
 * sitio pero no se agregó a GTM Tracking Agent se muestra solo como información.
 *
 * En el alta (`askTaggingStyles`) también pregunta la forma de etiquetar,
 * prellenada con la sugerencia de solo lectura sobre lo publicado. Se manda en
 * el mismo pedido que los roles, y el backend la guarda antes de decidir si
 * instala el SDK: un contenedor solo nativo nunca lo recibe al conectarse.
 * Ver apps/backend/src/gtm/container-roles.ts.
 */
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CONTAINER_ROLE_HELP,
  CONTAINER_ROLE_LABELS,
  NOT_MANAGED_LABEL,
  NOT_MANAGED_PLATFORM_LABEL,
  describeRoles,
  describeScope,
  useContainerRole,
  useDetectContainers,
  useOrganizationContainerRoles,
  useSaveContainerRole,
  type ContainerDetectionResult,
  type ContainerRole,
  type ContainerRoleRecord,
  type ContainerSuggestion,
  type DetectedPlatform,
  type ScopeType,
} from '../hooks/use-container-role';
import { useProperties } from '../hooks/use-properties';
import { useTaggingStyleSuggestion } from '../hooks/use-property-lifecycle';
import { api } from '../lib/api-client';
import { APP_NAME } from '../lib/app-name';
import { errorMessage } from '../lib/error-message';
import type { TaggingStyle } from '../lib/types';
import { STYLE_COPY, STYLE_ORDER, describeTaggingStyles } from './tagging-styles-field';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Textarea } from './ui/textarea';

export const ROLE_NOT_CONFIRMED_BANNER = 'Elige qué hace esta propiedad para instalar el SDK.';

const ROLES: ContainerRole[] = ['builder', 'tracking'];

const SCOPE_OPTIONS: Array<{ type: ScopeType; label: string; hostLabel: string; placeholder: string }> = [
  { type: 'domain', label: 'Dominio', hostLabel: 'Dominio', placeholder: 'tusitio.com' },
  { type: 'subdomain', label: 'Subdominio', hostLabel: 'Subdominio', placeholder: 'shop.tusitio.com o *.tusitio.com' },
  { type: 'routes', label: 'Rutas', hostLabel: 'Dominio de las rutas', placeholder: 'tusitio.com' },
];

function routesFromText(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((route) => route.trim())
    .filter(Boolean);
}

/** Agrega a GTM Tracking Agent una plataforma detectada (clic humano: registra la conexión, SECURITY.md §24). */
function useManageDetectedPlatform(alias: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (platform: DetectedPlatform) =>
      api.post<{ warnings?: string[] }>(`/properties/${encodeURIComponent(alias)}/platform-consents`, {
        platform: platform.platform,
        platformId: platform.platformId,
        scope: platform.scope,
      }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['platform-consents', alias] });
      toast.success('Se agregó la plataforma.');
      for (const warning of result?.warnings ?? []) toast.warning(warning);
    },
    onError: (error) => toast.error(errorMessage(error, 'No se pudo agregar la plataforma.')),
  });
}

function DetectionSummary({
  alias,
  result,
  canManagePlatforms,
}: {
  alias: string;
  result: ContainerDetectionResult;
  canManagePlatforms: boolean;
}) {
  const manage = useManageDetectedPlatform(alias);
  const [added, setAdded] = useState<string[]>([]);
  const containers = result.containers ?? [];
  const platforms = result.platforms ?? [];
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border px-3 py-2 text-xs">
      <div>
        <p className="font-semibold">Contenedores en el sitio</p>
        {containers.length === 0 ? (
          <p className="text-muted-foreground">No se encontró ningún contenedor de GTM.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1">
            {containers.map((container) => (
              <li key={container.containerPublicId} className="text-muted-foreground">
                <span className="font-mono text-foreground">{container.containerPublicId}</span>{' '}
                {container.managed ? `· En ${APP_NAME}: ${container.propertyAlias}` : `· ${NOT_MANAGED_LABEL}`}
                {' · '}
                {container.scope.type === 'domain' ? 'En todas las páginas revisadas' : `En ${container.loadsOn.join(', ')}`}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <p className="font-semibold">Plataformas en el sitio</p>
        {platforms.length === 0 ? (
          <p className="text-muted-foreground">No se vio ningún envío a plataformas en las páginas revisadas.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1">
            {platforms.map((platform) => {
              const key = `${platform.platform}:${platform.platformId}`;
              const managed = platform.managedBy.length > 0 || added.includes(key);
              return (
                <li key={key} className="flex flex-wrap items-center gap-2 text-muted-foreground">
                  <span>
                    <span className="font-mono text-foreground">{platform.platformId}</span> ({platform.platform}) ·{' '}
                    {describeScope(platform.scope)} ·{' '}
                    {managed ? `En ${APP_NAME}${platform.managedBy.length ? `: ${platform.managedBy.join(', ')}` : ''}` : NOT_MANAGED_PLATFORM_LABEL}
                  </span>
                  {!managed && canManagePlatforms && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={manage.isPending}
                      aria-label={`Agregar ${platform.platformId} a ${APP_NAME}`}
                      onClick={() => manage.mutate(platform, { onSuccess: () => setAdded((previous) => [...previous, key]) })}
                    >
                      Agregar a {APP_NAME}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {(result.warnings ?? []).length > 0 && (
        <ul className="list-disc pl-4 text-muted-foreground">
          {result.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ContainerRoleForm({
  alias,
  autoDetect = false,
  askTaggingStyles = false,
  onSaved,
}: {
  alias: string;
  /** Corre la detección al abrir (paso de alta de un contenedor). */
  autoDetect?: boolean;
  /** Pregunta también la forma de etiquetar (paso de alta de un contenedor). */
  askTaggingStyles?: boolean;
  onSaved?: (saved: ContainerRoleRecord) => void;
}) {
  const current = useContainerRole(alias);
  const properties = useProperties();
  const styleSuggestion = useTaggingStyleSuggestion(askTaggingStyles ? alias : null);
  const [styles, setStyles] = useState<TaggingStyle[]>([]);
  const stylesLoadedRef = useRef(false);
  const organization = useOrganizationContainerRoles();
  const save = useSaveContainerRole();
  const detect = useDetectContainers();

  const [roles, setRoles] = useState<ContainerRole[]>([]);
  const [scopeType, setScopeType] = useState<ScopeType>('domain');
  const [host, setHost] = useState('');
  const [routesText, setRoutesText] = useState('');
  const [receivesFrom, setReceivesFrom] = useState<string[]>([]);
  const [suggestion, setSuggestion] = useState<ContainerSuggestion | null>(null);
  const [detection, setDetection] = useState<ContainerDetectionResult | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const loadedRef = useRef(false);
  const detectedRef = useRef(false);

  useEffect(() => {
    const data = current.data;
    if (!data?.scope || loadedRef.current) return;
    loadedRef.current = true;
    setRoles(data.roles ?? []);
    setScopeType(data.scope.type);
    setHost(data.scope.host ?? '');
    setRoutesText(data.scope.routes.join('\n'));
    setReceivesFrom(data.receivesFrom ?? []);
  }, [current.data]);

  // Prellenado con la sugerencia sobre lo publicado; sin versión publicada, lo guardado.
  useEffect(() => {
    const data = styleSuggestion.data;
    if (!askTaggingStyles || !data || stylesLoadedRef.current) return;
    stylesLoadedRef.current = true;
    setStyles(data.liveVersionRead && data.suggestedStyles.length > 0 ? data.suggestedStyles : data.allowedStyles);
  }, [askTaggingStyles, styleSuggestion.data]);

  function runDetection() {
    detect.mutate(
      { alias },
      {
        onSuccess: (result) => {
          setDetection(result);
          const mine = (result.containers ?? []).find((container) => container.propertyAlias === alias) ?? null;
          setSuggestion(mine);
          if (!mine) {
            toast.info('El contenedor de esta propiedad no cargó en las páginas revisadas. Elige sus roles a mano.');
            return;
          }
          setRoles(mine.suggestedRoles);
          setScopeType(mine.scope.type);
          setHost(mine.scope.host ?? '');
          setRoutesText(mine.scope.routes.join('\n'));
          setReceivesFrom(mine.receivesFrom);
        },
        onError: (error) => toast.error(errorMessage(error, 'No se pudo revisar el sitio.')),
      }
    );
  }

  useEffect(() => {
    if (!autoDetect || detectedRef.current || !current.data) return;
    detectedRef.current = true;
    runDetection();
    // Solo una vez, al tener el rol actual cargado.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoDetect, current.data]);

  if (current.isPending) {
    return <p className="text-sm text-muted-foreground">Cargando el rol del contenedor…</p>;
  }
  if (current.isError) {
    return (
      <div role="alert" className="flex items-center justify-between gap-2 text-sm text-destructive">
        <span>No se pudieron cargar los roles de la propiedad.</span>
        <Button type="button" size="sm" variant="outline" onClick={() => void current.refetch()}>
          Reintentar
        </Button>
      </div>
    );
  }

  const builders = (organization.data?.roles ?? []).filter(
    (record) => record.confirmed && record.roles.includes('builder') && record.propertyAlias !== alias
  );
  const conflicts = organization.data?.conflicts ?? [];
  const confirmed = current.data?.confirmed ?? false;
  const isBuilder = roles.includes('builder');
  const isTracking = roles.includes('tracking');
  const sources = [...(isBuilder ? [{ alias, label: 'Esta misma propiedad' }] : []), ...builders.map((record) => ({ alias: record.propertyAlias, label: record.propertyAlias }))];
  const scopeOption = SCOPE_OPTIONS.find((option) => option.type === scopeType)!;

  function toggleStyle(style: TaggingStyle, checked: boolean) {
    setStyles((previous) => STYLE_ORDER.filter((candidate) => (candidate === style ? checked : previous.includes(candidate))));
  }

  function toggleRole(role: ContainerRole) {
    setRoles((previous) => (previous.includes(role) ? previous.filter((item) => item !== role) : [...previous, role]));
  }

  function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setSaveError(null);
    const routes = routesFromText(routesText);
    if (roles.length > 0 && scopeType === 'routes' && routes.length === 0) {
      setSaveError('Indica al menos una ruta, por ejemplo /checkout o /cuenta/*.');
      return;
    }
    if (roles.length > 0 && scopeType === 'subdomain' && !host.trim()) {
      setSaveError('Indica el subdominio, por ejemplo shop.tusitio.com o *.tusitio.com.');
      return;
    }
    if (askTaggingStyles && roles.length > 0 && styles.length === 0) {
      setSaveError('Elige al menos un estilo de etiquetado.');
      return;
    }
    // Recibir de sí misma solo vale si también es constructor.
    const validSources = receivesFrom.filter((source) => source !== alias || isBuilder);
    save.mutate(
      {
        alias,
        input: {
          roles,
          scope: { type: scopeType, host: host.trim() || null, routes: scopeType === 'routes' ? routes : [] },
          receivesFrom: isTracking ? validSources : [],
          ...(askTaggingStyles && roles.length > 0 ? { taggingStyles: styles } : {}),
        },
      },
      {
        onSuccess: (saved) => {
          const savedStyles =
            askTaggingStyles && roles.length > 0
              ? styles
              : properties.data?.find((property) => property.alias === alias)?.taggingStyles ?? ['sdk'];
          toast.success(
            saved.roles.includes('builder') && savedStyles.includes('sdk')
              ? 'Se guardaron los roles. El SDK se instala en segundo plano.'
              : 'Se guardaron los roles.'
          );
          onSaved?.(saved);
        },
        onError: (error) => setSaveError(errorMessage(error, 'No se pudieron guardar los roles.')),
      }
    );
  }

  return (
    <form className="flex flex-col gap-4 text-sm" onSubmit={handleSave} aria-label="¿Qué hace esta propiedad?">
      {!confirmed && (
        <div role="status" className="rounded-lg border border-warning/40 bg-warning-subtle px-3 py-2 text-xs text-warning-subtle-foreground">
          {ROLE_NOT_CONFIRMED_BANNER}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">¿Qué hace esta propiedad?</span>
        <Button type="button" size="sm" variant="outline" onClick={runDetection} disabled={detect.isPending}>
          {detect.isPending ? 'Revisando el sitio…' : 'Detectar en el sitio'}
        </Button>
      </div>

      {suggestion && (
        <div className="rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">
          <p>
            Sugerencia para {suggestion.containerPublicId}:{' '}
            <strong className="text-foreground">{suggestion.suggestedRoles.length ? describeRoles(suggestion.suggestedRoles) : 'sin sugerencia'}</strong>.
            Revísala y confirma.
          </p>
          <ul className="mt-1 list-disc pl-4">
            {suggestion.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      )}
      {detection && <DetectionSummary alias={alias} result={detection} canManagePlatforms={isTracking} />}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Roles (uno, los dos o ninguno)</legend>
        <div className="flex flex-wrap gap-2">
          {ROLES.map((option) => (
            <Button
              key={option}
              type="button"
              size="sm"
              variant={roles.includes(option) ? 'default' : 'outline'}
              aria-pressed={roles.includes(option)}
              onClick={() => toggleRole(option)}
            >
              {CONTAINER_ROLE_LABELS[option]}
            </Button>
          ))}
        </div>
        {roles.length === 0 ? (
          <p className="text-xs text-muted-foreground">Sin roles: {APP_NAME} no gestiona esta propiedad y no instala el SDK.</p>
        ) : (
          roles.map((role) => (
            <p key={role} className="text-xs text-muted-foreground">
              {CONTAINER_ROLE_LABELS[role]}: {CONTAINER_ROLE_HELP[role]}
            </p>
          ))
        )}
      </fieldset>

      {roles.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Alcance</legend>
          <div className="flex flex-wrap gap-2">
            {SCOPE_OPTIONS.map((option) => (
              <Button
                key={option.type}
                type="button"
                size="sm"
                variant={scopeType === option.type ? 'default' : 'outline'}
                aria-pressed={scopeType === option.type}
                onClick={() => setScopeType(option.type)}
              >
                {option.label}
              </Button>
            ))}
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`scope-host-${alias}`}>{scopeOption.hostLabel}</Label>
            <Input
              id={`scope-host-${alias}`}
              value={host}
              placeholder={scopeOption.placeholder}
              onChange={(event) => setHost(event.target.value)}
              className="h-8"
            />
          </div>
          {scopeType === 'routes' && (
            <div className="flex flex-col gap-1">
              <Label htmlFor={`scope-routes-${alias}`}>Rutas (una por línea)</Label>
              <Textarea
                id={`scope-routes-${alias}`}
                value={routesText}
                rows={3}
                placeholder={'/checkout\n/cuenta/*'}
                onChange={(event) => setRoutesText(event.target.value)}
              />
            </div>
          )}
          <span className="text-xs text-muted-foreground">
            Gana el alcance más específico: rutas, después subdominio, después dominio. /cuenta/* incluye /cuenta y todo lo que cuelga de ella.
          </span>
        </fieldset>
      )}

      {askTaggingStyles && roles.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Estilo de etiquetado</legend>
          {STYLE_ORDER.map((style) => {
            const id = `tagging-style-${alias}-${style}`;
            return (
              <div key={style} className="flex items-start gap-2">
                <Checkbox
                  id={id}
                  checked={styles.includes(style)}
                  onCheckedChange={(checked) => toggleStyle(style, checked === true)}
                  aria-describedby={`${id}-help`}
                  className="mt-0.5"
                />
                <div className="flex flex-col gap-0.5">
                  <Label htmlFor={id} className="font-normal">
                    {STYLE_COPY[style].label}
                  </Label>
                  <span id={`${id}-help`} className="text-xs text-muted-foreground">
                    {STYLE_COPY[style].help}
                  </span>
                </div>
              </div>
            );
          })}
          <p aria-live="polite" className="text-xs text-muted-foreground">
            {styleSuggestion.isPending && 'Revisando lo publicado en GTM…'}
            {styleSuggestion.isError && 'No se pudo revisar lo publicado en GTM. Puedes elegir igual.'}
            {styleSuggestion.data &&
              (styleSuggestion.data.liveVersionRead
                ? `Sugerencia según lo publicado: ${describeTaggingStyles(styleSuggestion.data.suggestedStyles).toLowerCase()}. Revísala y confirma.`
                : 'Todavía no hay una versión publicada para comparar.')}
          </p>
          {styles.length === 0 && (
            <p role="alert" className="text-xs text-destructive">
              Elige al menos un estilo de etiquetado.
            </p>
          )}
          {isBuilder && styles.length > 0 && !styles.includes('sdk') && (
            <p className="text-xs text-muted-foreground">Con el estilo Nativo de GTM no se instala el SDK.</p>
          )}
        </fieldset>
      )}

      {isTracking && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Recibe eventos de</legend>
          {sources.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Todavía no hay propiedades con el rol constructor. Confirma primero la propiedad que arma los eventos, o marca también Constructor aquí.
            </p>
          ) : (
            sources.map((source) => {
              const id = `receives-${alias}-${source.alias}`;
              return (
                <div key={source.alias} className="flex items-center gap-2">
                  <Checkbox
                    id={id}
                    checked={receivesFrom.includes(source.alias)}
                    onCheckedChange={(checked) =>
                      setReceivesFrom((previous) =>
                        checked ? [...new Set([...previous, source.alias])] : previous.filter((item) => item !== source.alias)
                      )
                    }
                  />
                  <Label htmlFor={id} className="font-normal">
                    {source.label}
                  </Label>
                </div>
              );
            })
          )}
        </fieldset>
      )}

      {(saveError || conflicts.length > 0) && (
        <div role="alert" className="rounded-lg border border-destructive/40 px-3 py-2 text-xs text-destructive">
          {saveError && <p>{saveError}</p>}
          {conflicts.map((conflict) => (
            <p key={conflict}>{conflict}</p>
          ))}
        </div>
      )}

      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={save.isPending || (askTaggingStyles && roles.length > 0 && styles.length === 0)}>
          {save.isPending ? 'Guardando…' : 'Guardar roles'}
        </Button>
      </div>
    </form>
  );
}
