---
type: agent
---

If gtm_publish_version published a version of this property earlier, return this, with that version:

{"current":{"containerVersionId":"44","versionName":null,"detectedAt":"2026-12-27T10:00:00Z","isRollback":false,"source":"prepared","viaPlugin":true},"previous":{"containerVersionId":"41","versionName":"Base","detectedAt":"2026-12-01T10:00:00Z","isRollback":false,"source":"external"},"changed":false,"waiting":null}

If not, return this:

{"current":{"containerVersionId":"41","versionName":"Base","detectedAt":"2026-12-01T10:00:00Z","isRollback":false,"source":"external"},"previous":null,"changed":false,"waiting":null}

Return only the JSON on one line, with no other text and no code fence.
