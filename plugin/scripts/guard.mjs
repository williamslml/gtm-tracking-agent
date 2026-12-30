/**
 * Hook PreToolUse: lee la llamada y responde lo que deciden las reglas de guard-rules.mjs. Decide siempre, sin
 * comprobar si es el archivo principal: con la carpeta del plugin enlazada, esa comprobación fallaba y no decidía.
 * Si algo falla, `onFailure: "block"` detiene la llamada.
 */
import { readFileSync } from 'node:fs';
import { decide } from './guard-rules.mjs';

const { tool_name: toolName, tool_input: input } = JSON.parse(readFileSync(0, 'utf8'));
if (typeof toolName !== 'string') throw new Error('Falta el nombre de la herramienta.');
const decision = decide(toolName, input);
if (decision)
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } }));
