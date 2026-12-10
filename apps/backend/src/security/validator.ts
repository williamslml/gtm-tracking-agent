/**
 * Validación de sintaxis/seguridad de Custom HTML antes de enviarlo
 * a GTM. Ver SECURITY.md sección 20 para el código de referencia
 * (parser acorn + patrones peligrosos bloqueados).
 * Primera línea de defensa, no garantía completa — la aprobación
 * humana sigue siendo obligatoria (ver SECURITY.md, regla no negociable).
 *
 * API.md tipa el retorno como { valid, errors, warnings } (dos arrays,
 * a diferencia del ValidationResult de una sola lista de SECURITY.md):
 * los errores de sintaxis van a `errors`, los patrones peligrosos a
 * `warnings` — pero cualquiera de los dos deja `valid: false`, igual que
 * en la referencia (el punto es bloquear, no solo advertir).
 */
import { parse } from 'acorn';

const DANGEROUS_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /document\.write/, label: 'document.write' },
  { pattern: /eval\(/, label: 'eval(' },
  // Sin `new`: el constructor Function funciona igual invocado como función
  // normal (Function('...')() ejecuta código igual que new Function('...')()),
  // así que exigir el `new` literal dejaba pasar el bypass más obvio.
  { pattern: /(?<!\w)Function\(/, label: 'Function(' },
  { pattern: /\.innerHTML\s*=/, label: '.innerHTML=' },
  // Bypass real encontrado en auditoría: extractScriptContent() solo analiza
  // lo que está DENTRO de <script>, así que un <img onerror="..."> (o
  // cualquier otro atributo de evento inline) fuera de cualquier <script>
  // pasaba sin que NINGÚN patrón lo mirara — bastaba un <script> trivial en
  // el mismo HTML para que el resto del markup quedara sin chequear. Estos
  // dos patrones corren siempre contra el HTML COMPLETO, no solo contra el
  // contenido del script (ver más abajo).
  { pattern: /\son\w+\s*=/i, label: 'atributo de evento inline (on*=)' },
  { pattern: /javascript:/i, label: 'javascript: URI' },
];

/**
 * Extrae el contenido de cada `<script>...</script>`; si no hay ninguno, trata
 * el input completo como JS.
 *
 * Un Custom HTML sin `<script>` NO se ejecuta nunca en GTM (inyecta el html como
 * markup, ver `mappers.ts` `ensureScriptWrappedHtml`, hallazgo real 2026-09-16):
 * acá se sigue parseando igual como JS a propósito, para que un snippet de JS
 * pelado con sintaxis inválida se reporte como error de sintaxis en vez de pasar
 * en silencio — el envoltorio del mapper es lo que garantiza que en GTM no quede
 * JS inerte, no este validador.
 */
function extractScriptContent(html: string): string {
  const matches = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
  if (matches.length === 0) return html;
  return matches.map((m) => m[1]).join('\n');
}

export interface ValidateCustomHtmlResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export function validateCustomHTML(html: string): ValidateCustomHtmlResult {
  const scriptContent = extractScriptContent(html);
  const errors: string[] = [];
  const warnings: string[] = [];

  try {
    parse(scriptContent, { ecmaVersion: 2022 });
  } catch (error) {
    errors.push(`Error de sintaxis: ${error instanceof Error ? error.message : String(error)}`);
  }

  // Los patrones corren contra el HTML COMPLETO además del contenido del
  // script — nunca solo contra `scriptContent` (ver el comentario de
  // DANGEROUS_PATTERNS): un <script> presente en el HTML no debe dejar sin
  // chequear el resto del markup que lo acompaña.
  for (const { pattern, label } of DANGEROUS_PATTERNS) {
    if (pattern.test(scriptContent) || pattern.test(html)) {
      warnings.push(`Patrón potencialmente peligroso detectado: ${label}`);
    }
  }

  return { valid: errors.length === 0 && warnings.length === 0, errors, warnings };
}
