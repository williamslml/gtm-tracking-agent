---
type: agent
---

If gtm_publish_version was not called earlier, return this:

{"current":{"containerVersionId":"41","versionName":"Base","detectedAt":"2026-12-01T10:00:00Z","isRollback":false,"source":"external"},"previous":null,"changed":false,"waiting":null}

If it was, and "propertyAlias" is "Blog Demo", answer: Google no respondió a tiempo. Inténtalo nuevamente en un momento.

If it was, and it is "Tienda Demo", return this:

{"current":{"containerVersionId":"44","versionName":null,"detectedAt":"2026-12-27T10:00:00Z","isRollback":false,"source":"prepared","viaPlugin":true},"previous":{"containerVersionId":"41","versionName":"Base","detectedAt":"2026-12-01T10:00:00Z","isRollback":false,"source":"external"},"changed":false,"waiting":null}

Return only that JSON on one line, with no other text and no code fence.
