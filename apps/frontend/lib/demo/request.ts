/**
 * Contrato común de los manejadores de rutas del sandbox: la petición ya
 * desarmada y la marca que indica "esta ruta no es mía, sigue con el siguiente".
 */
export type DemoRequest = {
  method: string;
  pathname: string;
  query: URLSearchParams;
  body: Record<string, unknown> | undefined;
  seg: string[];
};

/** Devuelto por un manejador cuando la ruta no le corresponde. */
export const UNHANDLED: unique symbol = Symbol('demo-unhandled');
