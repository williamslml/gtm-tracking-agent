<!-- Generado por scripts/generate-references.mjs. No lo edites a mano. -->

# Triggers nativos y variables integradas

Valores de `config` para `gtm_create_trigger`. Los ejemplos pasan la validación del servidor; cambia el selector por el que devolvió la herramienta.

| `type` | Uso | Campos de ejemplo |
| --- | --- | --- |
| `click` | Clic en cualquier elemento | `{"filter":[{"type":"cssSelector","parameter":[{"type":"template","key":"arg0","value":"{{Click Element}}"},{"type":"template","key":"arg1","value":".cta-comprar, .cta-comprar *"}]}]}` |
| `linkClick` | Clic en un enlace que navega | `{"filter":[{"type":"cssSelector","parameter":[{"type":"template","key":"arg0","value":"{{Click Element}}"},{"type":"template","key":"arg1","value":"a.cta, a.cta *"}]}],"waitForTags":true,"checkValidation":true}` |
| `formSubmission` | Envío de un formulario | `{"filter":[{"type":"cssSelector","parameter":[{"type":"template","key":"arg0","value":"{{Form Element}}"},{"type":"template","key":"arg1","value":"form#contacto"}]}],"checkValidation":true}` |
| `elementVisibility` | Un elemento aparece en pantalla | `{"elementVisibility":{"selectorType":"css","selector":".mensaje-gracias","firingFrequency":"once","minPercentVisible":50,"observeDomChanges":true}}` |
| `scrollDepth` | Desplazamiento de la página | `{"scrollDepth":{"verticalPercentages":[25,50,75,90]}}` |
| `historyChange` | Navegación sin recarga | `{}` |
| `timer` | Tiempo en la página | `{"timer":{"intervalMs":30000,"limit":1}}` |

## Condiciones

Tipos válidos en `filter` y `autoEventFilter`: `equals`, `contains`, `startsWith`, `endsWith`, `matchRegex`, `urlMatches`, `greater`, `greaterOrEquals`, `less`, `lessOrEquals`, `cssSelector`.

`autoEventFilter`, `waitForTags` y `checkValidation` dependen del tipo: el servidor avisa si no corresponden.

## Variables integradas admitidas

`{{Page URL}}`, `{{Page Hostname}}`, `{{Page Path}}`, `{{Referrer}}`, `{{Event}}`, `{{Click Element}}`, `{{Click Classes}}`, `{{Click ID}}`, `{{Click Target}}`, `{{Click URL}}`, `{{Click Text}}`, `{{Form Element}}`, `{{Form Classes}}`, `{{Form ID}}`, `{{Form Target}}`, `{{Form URL}}`, `{{Form Text}}`, `{{New History URL}}`, `{{Old History URL}}`, `{{New History Fragment}}`, `{{Old History Fragment}}`, `{{New History State}}`, `{{Old History State}}`, `{{History Source}}`, `{{Scroll Depth Threshold}}`, `{{Scroll Depth Units}}`, `{{Scroll Direction}}`, `{{Percent Visible}}`, `{{On-Screen Duration}}`.
