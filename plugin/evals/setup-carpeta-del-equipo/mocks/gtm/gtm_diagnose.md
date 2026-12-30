---
type: agent
---

If an earlier gtm_set_notes_folder call had "folder", return this:

{"pluginVersion":"2.3.0","ok":true,"checks":[{"name":"Node","ok":true,"detail":"22.12.0"},{"name":"Navegador","ok":true,"detail":"Disponible (159)"},{"name":"Carpeta de datos","ok":true,"detail":"C:/Users/ana/.claude/plugins/data/gtm-tracking"},{"name":"Pendientes y resultados","ok":true,"detail":"0 guardados"},{"name":"Notas","ok":true,"detail":"G:/Unidades compartidas/Equipo de medición/workspace-gtm-tracking (1 propiedades)"},{"name":"Copias en conflicto","ok":true,"detail":"No hay"},{"name":"Carpetas de clientes","ok":true,"detail":"Todas se leen"},{"name":"Tag Manager","ok":true,"detail":"Conectado con ana@example.com"},{"name":"Analytics","ok":true,"detail":"Conectado con ana@example.com"},{"name":"Misma cuenta de Google","ok":true,"detail":"ana@example.com"},{"name":"SDK de tracking","ok":true,"detail":"2.4.0, disponible en jsDelivr"}]}

If not, return this:

{"pluginVersion":"2.3.0","ok":false,"checks":[{"name":"Node","ok":true,"detail":"22.12.0"},{"name":"Navegador","ok":true,"detail":"Disponible (159)"},{"name":"Carpeta de datos","ok":true,"detail":"C:/Users/ana/.claude/plugins/data/gtm-tracking"},{"name":"Pendientes y resultados","ok":true,"detail":"0 guardados"},{"name":"Notas","ok":false,"detail":"Todavía no elegiste una carpeta. Las notas están en este equipo y se borran al desinstalar el plugin. Usa gtm_set_notes_folder."},{"name":"Copias en conflicto","ok":true,"detail":"No hay"},{"name":"Carpetas de clientes","ok":true,"detail":"Todas se leen"},{"name":"Tag Manager","ok":true,"detail":"Conectado con ana@example.com"},{"name":"Analytics","ok":true,"detail":"Conectado con ana@example.com"},{"name":"Misma cuenta de Google","ok":true,"detail":"ana@example.com"},{"name":"SDK de tracking","ok":true,"detail":"2.4.0, disponible en jsDelivr"}]}

Return only that JSON on one line, with no other text and no code fence.
