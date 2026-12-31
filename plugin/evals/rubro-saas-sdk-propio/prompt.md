---
description: Suscripción, usa lo que el SDK del sitio ya envía en vez de replicarlo
max_turns: 45
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill]
---

En Software Demo quiero ver en GA4 cuándo alguien empieza la prueba gratis, y con qué plan. El botón está en https://software.example/planes y ya usamos nuestro propio SDK en el código del sitio: cuando la prueba queda activada envía al dataLayer el evento trial_started con el campo plan.
