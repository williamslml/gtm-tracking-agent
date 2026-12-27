# Edición segura del código

Otros agentes pueden estar editando en paralelo y los cambios sin commit no tienen respaldo, así que una poda mal hecha en un archivo grande puede ser imposible de revertir. Estas reglas evitan borrar de más.

## Reglas

1. **Nunca borres ni reemplaces por rango de líneas con anclas difusas.** Si hay que
   quitar un bloque, usa el ancla **exacta** de inicio y de fin (línea completa,
   comparación estricta), no búsquedas hacia atrás por "la primera línea que
   empiece con…".
2. **Verifica de sanidad ANTES de escribir.** El texto a borrar tiene que contener
   lo que esperas y **no** contener lo que no (por ejemplo, el cuerpo de una función
   vecina o el registro de listeners que deben quedar). Si la verificación falla, el
   script **aborta sin escribir**.
3. **Un cambio destructivo por vez, con `tsc` (y los tests del área) después.** No
   encadenes varias podas en el mismo paso: si algo se rompe, no vas a saber cuál
   fue.
4. **Nada de escrituras fuera del repo sin necesidad**: los scripts temporales viven
   en el directorio temporal acordado y se borran al terminar.
5. **Si no hay red de seguridad (git o un commit reciente), la prudencia es la red.** Prefiere dejar algo
   documentado como pendiente antes que arriesgar un archivo grande y crítico.

## Cuándo NO aplica

- Ediciones puntuales con `edit` (reemplazo exacto de un texto único) no necesitan
  este ritual: ya son quirúrgicas por construcción.
- Lecturas, búsquedas y comandos de solo lectura no están alcanzados por esta regla.
