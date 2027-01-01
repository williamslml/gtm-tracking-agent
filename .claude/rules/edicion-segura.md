# Edición segura del código

Otros agentes pueden estar editando a la vez, y lo que no tiene commit no se puede recuperar.

- Nunca borres ni reemplaces por un rango de líneas ni desde «la primera que empiece con…». Para quitar un bloque usa como ancla la línea completa de inicio y la de fin.
- Antes de escribir, comprueba que el texto que vas a quitar contenga lo que esperas y no lo que debe quedar. Un script que no lo cumple termina sin escribir.
- Un cambio destructivo por vez, con los tipos y las pruebas del área después.
- No escribas fuera del repositorio sin necesidad. Los guiones temporales van en la carpeta temporal y se borran al terminar.
- Sin git o un commit reciente, deja el borrado como pendiente antes que arriesgar un archivo grande.
