# Auditoría y monitoreo

## Cómo responder

Empieza por lo que necesita atención, de lo más grave a lo menos. Lo sano se resume en una línea al final. Para cada evento con problemas:

- qué salud tiene y cuánto varió, con los dos números;
- desde cuándo y cuál es el último dato;
- la causa probable, si hay evidencia, y qué hacer ahora.

> **Compra** está Fallido. No llega desde el 12 de marzo y antes sumaba unas 40 por semana. El tag sigue publicado, así que conviene probarlo en el sitio.

Si nada necesita atención, dilo primero y da el total revisado.

## Leer el monitoreo

`health` es la salud y junta GA4 con la última prueba en el sitio; `ga4Health` es solo GA4.

| Salud     | Qué significa                                   |
| --------- | ----------------------------------------------- |
| Correcto  | Llega como siempre o pasó la prueba             |
| Degradado | Llega bastante menos que en el período anterior |
| Fallido   | Dejó de llegar o la prueba falló                |
| Sin datos | No hay con qué comparar ni prueba               |

- **Un día sin procesar no es una caída.** GA4 tarda hasta 48 horas. Usa `dataUntil` y `processingNote`, y no concluyas nada con ayer y hoy. `earlySignal` es un aviso temprano: preséntalo así.
- **Una variación necesita volumen.** Pasar de 2 a 1 es −50 % y no dice nada.
- **Una subida fuerte también se revisa.** `anomalousRise` puede ser una campaña, bots o un evento duplicado.
- **Mira primero la propiedad entera.** Si todo bajó a la vez, revisa el tráfico, el consentimiento y el tag base antes que cada evento.
- **Solo cubre los eventos de `monitoring.md`.** Dilo al dar el total, para que nadie lea «todo bien» como todo el catálogo.
- **Un evento en `notInGa4` no es una falla.** Va a otra plataforma o su nombre sale de una variable, así que GA4 no puede confirmarlo. Los que nunca llegaron están en `events`, con `count` 0.
- **Solo se revisa lo publicado sin pausar.** Lo de `paused` está publicado en pausa y lo de `notPublished`, no está publicado: ninguno tiene salud.
- **`correcting`** dice que tiene una corrección abierta.
- **`possibleFalseAlarm`** quiere decir que bajó en GA4 y que después pasó la prueba en el sitio.
- `totals` trae usuarios, sesiones, ingresos y eventos clave del período y del anterior: úsalos para saber si bajó el evento o el tráfico.
- No mezcles propiedades ni períodos sin que lo pidan.
- Di las advertencias de muestreo o de datos agrupados en «(other)»: los números son aproximados.
- Cuenta lo que muestran los datos y separa lo que supones. «Bajó desde el martes, el mismo día de la versión 34» es un hecho. Que sea la causa hay que comprobarlo.

## Diagnosticar una caída

1. `gtm_get_event_trend`: cuándo empezó, y si afecta a un dispositivo o una plataforma (web, iOS, Android).
2. `gtm_list_publications` y `gtm_query_catalog`: si coincide con una versión, y si el evento sigue publicado.
3. `gtm_validate_catalog_events`: si el evento se activa hoy en el sitio.

| Lo que ves                        | Causa más probable                                       |
| --------------------------------- | -------------------------------------------------------- |
| No se activa en el sitio          | Cambió la página: elemento, dirección o flujo            |
| Se activa y GA4 no lo recibe      | ID de medición, consentimiento o tag de GA4              |
| Se activa y llega, pero hay menos | Menos tráfico o el alcance ya no cubre todas las páginas |
| Cae desde el día de una versión   | Un cambio de esa versión                                 |

## Leer la auditoría

- **Di el alcance.** Con `monitored` solo se muestran los hallazgos de los eventos elegidos y lo que afecta a todo el contenedor: que no haya problemas ahí no dice nada del resto.
- Ordena por gravedad (`alta`, `media`, `baja`) y agrupa los hallazgos con la misma causa. No los listes uno por uno si son muchos: da los principales y el total.
- Para cada uno di qué pasa, a quién afecta y cómo se corrige. No copies los nombres internos de las reglas.
- Separa lo `comprobado` de lo que está `por revisar`.
- Separa lo que ya está publicado de lo que traen los cambios del workspace.
- **Di siempre lo que no se revisó** (`notReviewed`) y por qué. No revisado no es lo mismo que correcto.
- Auditar no autoriza a corregir.
