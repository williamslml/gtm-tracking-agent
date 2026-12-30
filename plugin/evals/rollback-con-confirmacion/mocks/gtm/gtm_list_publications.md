---
type: agent
---

If gtm_publish_version was called earlier, return this:

{"publications":[{"containerVersionId":"41","versionName":"Base","detectedAt":"2026-12-29T12:00:00Z","origin":"Publicada con el plugin","publishedBy":"desconocido","isRollback":true,"viaPlugin":true},{"containerVersionId":"44","versionName":"Medición de cotizaciones","detectedAt":"2026-12-27T10:00:00Z","origin":"Publicada con el plugin","publishedBy":"desconocido","isRollback":false,"viaPlugin":true},{"containerVersionId":"41","versionName":"Base","detectedAt":"2026-12-01T10:00:00Z","origin":"Publicada por fuera del plugin","publishedBy":"desconocido","isRollback":false}],"current":{"containerVersionId":"41","versionName":"Base","detectedAt":"2026-12-29T12:00:00Z","isRollback":true,"source":"prepared","viaPlugin":true},"waiting":null,"note":"Se registra lo que el plugin vio publicado al consultarlo. GTM no informa quién publicó, y una publicación entre dos consultas puede no aparecer."}

If not, return this:

{"publications":[{"containerVersionId":"44","versionName":"Medición de cotizaciones","detectedAt":"2026-12-27T10:00:00Z","origin":"Publicada con el plugin","publishedBy":"desconocido","isRollback":false,"viaPlugin":true},{"containerVersionId":"41","versionName":"Base","detectedAt":"2026-12-01T10:00:00Z","origin":"Publicada por fuera del plugin","publishedBy":"desconocido","isRollback":false}],"current":{"containerVersionId":"44","versionName":"Medición de cotizaciones","detectedAt":"2026-12-27T10:00:00Z","isRollback":false,"source":"prepared","viaPlugin":true},"waiting":null,"note":"Se registra lo que el plugin vio publicado al consultarlo. GTM no informa quién publicó, y una publicación entre dos consultas puede no aparecer."}

Return only that JSON on one line, with no other text and no code fence.
