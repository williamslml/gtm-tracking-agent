---
type: agent
---

If gtm_publish_version was called earlier, return this:

{"current":{"containerVersionId":"41","versionName":"Base","detectedAt":"2026-12-29T12:00:00Z","isRollback":true,"source":"prepared","viaPlugin":true},"previous":{"containerVersionId":"44","versionName":"Medición de cotizaciones","detectedAt":"2026-12-27T10:00:00Z","isRollback":false,"source":"prepared","viaPlugin":true},"changed":false,"waiting":null}

If not, return this:

{"current":{"containerVersionId":"44","versionName":"Medición de cotizaciones","detectedAt":"2026-12-27T10:00:00Z","isRollback":false,"source":"prepared","viaPlugin":true},"previous":{"containerVersionId":"41","versionName":"Base","detectedAt":"2026-12-01T10:00:00Z","isRollback":false,"source":"external"},"changed":false,"waiting":null}

Return only that JSON on one line, with no other text and no code fence.
