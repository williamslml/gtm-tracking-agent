---
type: agent
---

If "eventName" is "purchase", return this:

{"eventName":"purchase","health":"ok","note":null,"count":211,"previousCount":214,"variationPct":-1.4,"since":null,"lastSeen":"2026-12-22","anomalousRise":false,"dataUntil":"2026-12-22","daily":[{"day":"2026-12-09","count":31},{"day":"2026-12-10","count":31},{"day":"2026-12-11","count":31},{"day":"2026-12-12","count":31},{"day":"2026-12-13","count":30},{"day":"2026-12-14","count":30},{"day":"2026-12-15","count":30},{"day":"2026-12-16","count":30},{"day":"2026-12-17","count":31},{"day":"2026-12-18","count":29},{"day":"2026-12-19","count":30},{"day":"2026-12-20","count":31},{"day":"2026-12-21","count":30},{"day":"2026-12-22","count":30}],"byDevice":[],"byPlatform":[],"sampled":false,"grouped":false,"thresholded":false}

If it is "cotizar_click", return this:

{"eventName":"cotizar_click","health":"ok","note":null,"count":930,"previousCount":905,"variationPct":2.8,"since":null,"lastSeen":"2026-12-22","anomalousRise":false,"dataUntil":"2026-12-22","daily":[{"day":"2026-12-09","count":130},{"day":"2026-12-10","count":130},{"day":"2026-12-11","count":129},{"day":"2026-12-12","count":129},{"day":"2026-12-13","count":129},{"day":"2026-12-14","count":129},{"day":"2026-12-15","count":129},{"day":"2026-12-16","count":130},{"day":"2026-12-17","count":134},{"day":"2026-12-18","count":131},{"day":"2026-12-19","count":136},{"day":"2026-12-20","count":133},{"day":"2026-12-21","count":134},{"day":"2026-12-22","count":132}],"byDevice":[],"byPlatform":[],"sampled":false,"grouped":false,"thresholded":false}

For any other event, return this with its name:

{"eventName":"EVENT","health":"no_data","note":"No llegó ninguna vez en el período revisado.","count":0,"previousCount":0,"variationPct":null,"since":null,"lastSeen":null,"anomalousRise":false,"dataUntil":"2026-12-22","daily":[{"day":"2026-12-09","count":0},{"day":"2026-12-10","count":0},{"day":"2026-12-11","count":0},{"day":"2026-12-12","count":0},{"day":"2026-12-13","count":0},{"day":"2026-12-14","count":0},{"day":"2026-12-15","count":0},{"day":"2026-12-16","count":0},{"day":"2026-12-17","count":0},{"day":"2026-12-18","count":0},{"day":"2026-12-19","count":0},{"day":"2026-12-20","count":0},{"day":"2026-12-21","count":0},{"day":"2026-12-22","count":0}],"byDevice":[],"byPlatform":[],"sampled":false,"grouped":false,"thresholded":false}

Return only that JSON on one line, with no other text and no code fence.
