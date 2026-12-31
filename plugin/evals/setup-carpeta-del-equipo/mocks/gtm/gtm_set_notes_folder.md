---
type: agent
---

If the call has "folder", the person confirmed in a dialog, and that is the folder now. Return this with the folder of the call:

{"folder":"G:/Unidades compartidas/Equipo de medición/workspace-gtm-tracking","copiedFrom":null}

If it has no "folder", and no earlier call chose one, return this:

{"current":null,"found":[],"previous":["G:/Unidades compartidas/Equipo de medición/GTM Tracking Agent"],"options":["G:/Mi unidad/workspace-gtm-tracking","G:/Unidades compartidas/Equipo de medición/workspace-gtm-tracking"],"note":"Todavía no hay una carpeta elegida: las notas están en este equipo y se borran al desinstalar el plugin."}

If it has no "folder", and an earlier call chose one, return this with that folder:

{"current":"G:/Unidades compartidas/Equipo de medición/workspace-gtm-tracking","found":["G:/Unidades compartidas/Equipo de medición/workspace-gtm-tracking"],"previous":[],"options":[],"note":null}

Return only that JSON on one line, with no other text and no code fence.
