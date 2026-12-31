/**
 * Resume las rutas revisadas para que el resultado quepa: una entrada por plantilla, estructura y
 * controles ofrecidos, y aparte lo que se repite en casi todo el sitio.
 */
import type { NotPressed, RouteVisit } from './route-explorer.js';
import type { InventoryElement, InventoryRoute } from './route-inventory.js';

/** Parte de las rutas en la que algo tiene que estar para contarlo como común. */
const COMMON_SHARE = 0.8;
const MIN_ROUTES_FOR_COMMON = 3;

type Endpoint = RouteVisit['endpoints'][number];

/** `onlyIn`: no está en todas las rutas de la entrada. `missingIn`: es común, pero no está en esas. */
type Placed<T> = T & { onlyIn?: string[]; missingIn?: string[] };

export interface RouteGroup {
  template: string;
  /** Las distintas entre las rutas que cubre: con identificadores ocultos, varias se escriben igual. */
  paths: string[];
  count: number;
  viewports: InventoryRoute['viewports'];
  consent: InventoryRoute['consent'];
  elements: Array<Placed<InventoryElement>>;
  endpoints: Array<Placed<Endpoint>>;
  notPressed: Array<Placed<NotPressed>>;
  dataLayerEvents: string[];
  storageKeys: string[];
}

export interface CommonParts {
  elements: Array<Placed<InventoryElement>>;
  endpoints: Array<Placed<Endpoint>>;
  notPressed: Array<Placed<NotPressed>>;
}

export interface ReviewedRoute {
  route: InventoryRoute;
  structure: string;
}

const elementId = (element: InventoryElement) => `${element.kind}|${element.label}|${element.action ?? ''}`;
const endpointId = (endpoint: Endpoint) => JSON.stringify({ ...endpoint, count: 0 });
const notPressedId = (item: NotPressed) => `${item.label}|${item.reason}`;
const unique = <T>(values: T[]) => [...new Set(values)];

/**
 * Lo que se puede hacer en la ruta. Los enlaces no cuentan, porque cambian de una ficha a otra, ni
 * los números de un botón. Se compara lo visto en escritorio aceptando, que se mira en todas.
 */
const offerOf = (route: InventoryRoute) =>
  unique(
    route.elements
      .filter(
        (element) =>
          element.kind !== 'link' && element.viewports.includes('desktop') && element.consent.includes('accept')
      )
      .map((element) =>
        JSON.stringify([
          element.kind,
          element.label.replace(/\d+/g, '0'),
          element.method,
          element.action,
          element.fields,
        ])
      )
  )
    .sort()
    .join();

interface Seen<T> {
  item: T;
  routes: Set<InventoryRoute>;
}

/** Junta lo repetido y recuerda en qué rutas está cada cosa. */
function collect<T>(
  routes: InventoryRoute[],
  itemsOf: (route: InventoryRoute) => T[],
  idOf: (item: T) => string,
  merge: (into: T, next: T) => T
) {
  const seen = new Map<string, Seen<T>>();
  for (const route of routes) {
    for (const item of itemsOf(route)) {
      const id = idOf(item);
      const known = seen.get(id);
      if (known) known.item = merge(known.item, item);
      seen.set(id, { item: known?.item ?? item, routes: (known?.routes ?? new Set()).add(route) });
    }
  }
  return seen;
}

const mergeElement = (into: InventoryElement, next: InventoryElement): InventoryElement => ({
  ...into,
  viewports: unique([...into.viewports, ...next.viewports]),
  consent: unique([...into.consent, ...next.consent]),
});

/** Si a una ruta no se la miró donde algo aparece, no consta que no lo tenga. */
function lacking<T>(routes: InventoryRoute[], { item, routes: having }: Seen<T>): InventoryRoute[] {
  const { viewports, consent } = item as Partial<InventoryElement>;
  return routes.filter(
    (route) =>
      !having.has(route) &&
      (!viewports || viewports.some((v) => route.viewports.includes(v))) &&
      (!consent || consent.some((c) => route.consent.includes(c)))
  );
}

export function groupRoutes(reviewed: ReviewedRoute[]): { groups: RouteGroup[]; common: CommonParts } {
  const members = new Map<string, InventoryRoute[]>();
  for (const { route, structure } of reviewed) {
    const key = JSON.stringify([route.template, structure, offerOf(route)]);
    members.set(key, [...(members.get(key) ?? []), route]);
  }
  const grouped = [...members.values()];
  const all = reviewed.map((item) => item.route);
  const pathsOf = (routes: InventoryRoute[]) => unique(routes.map((route) => route.path));
  const common: CommonParts = { elements: [], endpoints: [], notPressed: [] };

  /** Saca lo común de todo el recorrido y devuelve lo propio de cada entrada. */
  const split = <T>(
    into: Array<Placed<T>>,
    itemsOf: (route: InventoryRoute) => T[],
    idOf: (item: T) => string,
    merge: (into: T, next: T) => T
  ) => {
    const shared = new Set<string>();
    // Lo de una sola plantilla con muchas fichas es de esa plantilla, no del sitio.
    if (all.length >= MIN_ROUTES_FOR_COMMON && grouped.length > 1) {
      for (const [id, found] of collect(all, itemsOf, idOf, merge)) {
        const groupsWithIt = grouped.filter((routes) => routes.some((route) => found.routes.has(route))).length;
        if (found.routes.size < all.length * COMMON_SHARE || groupsWithIt < Math.max(2, grouped.length / 2)) continue;
        const missing = lacking(all, found);
        shared.add(id);
        into.push({ ...found.item, ...(missing.length > 0 ? { missingIn: pathsOf(missing) } : {}) });
      }
    }
    return (routes: InventoryRoute[]): Array<Placed<T>> =>
      [...collect(routes, itemsOf, idOf, merge)]
        .filter(([id]) => !shared.has(id))
        .map(([, found]) => ({
          ...found.item,
          ...(lacking(routes, found).length > 0 ? { onlyIn: pathsOf([...found.routes]) } : {}),
        }));
  };

  const elements = split(common.elements, (route) => route.elements, elementId, mergeElement);
  const endpoints = split(
    common.endpoints,
    (route) => route.endpoints,
    endpointId,
    (into, next) => (next.count > into.count ? next : into)
  );
  const notPressed = split(
    common.notPressed,
    (route) => route.notPressed,
    notPressedId,
    (into) => into
  );

  return {
    common,
    groups: grouped.map((routes) => ({
      template: routes[0]!.template,
      paths: pathsOf(routes),
      count: routes.length,
      viewports: unique(routes.flatMap((route) => route.viewports)),
      consent: unique(routes.flatMap((route) => route.consent)),
      elements: elements(routes),
      endpoints: endpoints(routes),
      notPressed: notPressed(routes),
      dataLayerEvents: unique(routes.flatMap((route) => route.dataLayerEvents)),
      storageKeys: unique(routes.flatMap((route) => route.storageKeys)),
    })),
  };
}
