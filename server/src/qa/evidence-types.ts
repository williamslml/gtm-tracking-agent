/** Lo que deja una prueba: lo produce el QA y lo leen requerimientos y catálogo. */
export interface TestEvidence {
  event: string;
  /** Valores tal como salieron, con los datos personales ocultos. */
  parameters: Record<string, string | number | boolean>;
  platform: string;
  route: string;
  viewport: 'desktop' | 'mobile';
  at: string;
  /** `none`: la prueba no dependió de una respuesta del servidor. */
  response: 'real' | 'simulated' | 'none';
  status: 'passed' | 'failed' | 'blocked' | 'not_run';
  /** Huella de la configuración probada; si cambia, la evidencia no vale. */
  fingerprint: string;
  /** Sin captura cuando no pasó: nunca una imagen que parezca un éxito. */
  screenshot?: { path: string; of: 'element' | 'page' };
}
