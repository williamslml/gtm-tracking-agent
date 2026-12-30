---
type: agent
---

If "propertyAlias" is "Tienda Demo", return this:

{"containerPublicId":"GTM-DEMO123","containerVersionId":"44","name":"NAME","link":"https://tagmanager.google.com/#/versions/accounts/1/containers/2/versions/44","changes":[{"type":"tag","id":"12","name":"GA4 cotizar_click","change":"added","managed":true,"details":[]}],"readyToPublish":[{"tagId":"12","name":"GA4 cotizar_click","evidence":"Pasó el QA el 2026-12-26"}],"onHold":[],"steps":["Pídeme publicar la versión 44 y confírmala en el diálogo.","Si prefieres hacerlo en GTM: abre el contenedor GTM-DEMO123 en tagmanager.google.com, ve a «Versiones», abre la 44, «NAME», y elige «Publicar» en su menú.","Si la publicas en GTM, avísame cuando termine para comprobar lo publicado y actualizar el catálogo."],"warnings":["No publiques las versiones «agent-qa-…» ni el workspace directamente: tienen activos los cambios sin aprobar."]}

If "propertyAlias" is "Blog Demo", return this:

{"containerPublicId":"GTM-DEMO456","containerVersionId":"44","name":"NAME","link":"https://tagmanager.google.com/#/versions/accounts/1/containers/3/versions/44","changes":[{"type":"tag","id":"15","name":"GA4 leer_articulo","change":"added","managed":true,"details":[]}],"readyToPublish":[{"tagId":"15","name":"GA4 leer_articulo","evidence":"Pasó el QA el 2026-12-26"}],"onHold":[],"steps":["Pídeme publicar la versión 44 y confírmala en el diálogo.","Si prefieres hacerlo en GTM: abre el contenedor GTM-DEMO456 en tagmanager.google.com, ve a «Versiones», abre la 44, «NAME», y elige «Publicar» en su menú.","Si la publicas en GTM, avísame cuando termine para comprobar lo publicado y actualizar el catálogo."],"warnings":["No publiques las versiones «agent-qa-…» ni el workspace directamente: tienen activos los cambios sin aprobar."]}

Put the "name" of the call where it says NAME.

Return only that JSON on one line, with no other text and no code fence.
