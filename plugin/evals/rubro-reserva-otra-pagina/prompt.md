---
description: Reservas, el resultado llega en otra página y se guardan intento y plazo
max_turns: 45
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill]
---

En Reservas Demo quiero saber en GA4 cuántas reservas se confirman. Se piden en https://reservas.example/reservar con el botón Reservar, el pago se hace en otra página y la confirmación aparece en /reserva/confirmada, a veces varios minutos después. Si pasan 30 minutos sin confirmarse, quiero saberlo. Puedes probar con reservas de prueba, que no se cobran.
