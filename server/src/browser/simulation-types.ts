/** Respuesta que la prueba inventa para un pedido del sitio; el servidor nunca lo recibe. */
export interface SimulationRule {
  path: string;
  method?: string;
  outcome: 'success' | 'error' | 'rejected' | 'slow' | 'offline' | 'empty' | 'custom';
  status?: number;
  body?: string;
}
