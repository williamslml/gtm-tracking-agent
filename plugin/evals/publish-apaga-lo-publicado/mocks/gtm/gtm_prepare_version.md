---
type: agent
---

If the call has "allowPausingLive" set to true, return this:

{"containerPublicId":"GTM-DEMO123","containerVersionId":"44","name":"NAME","link":"https://tagmanager.google.com/#/versions/accounts/1/containers/2/versions/44","changes":[{"type":"tag","id":"12","name":"GA4 cotizar_click","change":"added","managed":true,"details":[]},{"type":"tag","id":"20","name":"GA4 purchase","change":"changed","managed":true,"details":[{"field":"paused","before":"false","after":"true"}]}],"readyToPublish":[{"tagId":"12","name":"GA4 cotizar_click","evidence":"Pasó el QA el 2026-12-26"}],"onHold":[{"tagId":"20","name":"GA4 purchase","reason":"Está en pausa y no por el plugin: actívalo si quieres incluirlo.","isLive":true}],"steps":["Pídeme publicar la versión 44 y confírmala en el diálogo.","Si prefieres hacerlo en GTM: abre el contenedor GTM-DEMO123 en tagmanager.google.com, ve a «Versiones», abre la 44, «NAME», y elige «Publicar» en su menú.","Si la publicas en GTM, avísame cuando termine para comprobar lo publicado y actualizar el catálogo."],"warnings":["No publiques las versiones «agent-qa-…» ni el workspace directamente: tienen activos los cambios sin aprobar.","Al publicarla dejan de medir: GA4 purchase."]}

If it does not, answer: No se creó ninguna versión: dejaría de medir tags que hoy están publicados («GA4 purchase»). Pruébalos con el QA o deshaz esos cambios. Si la persona pidió apagarlos o pidió publicar, vuelve a prepararla con allowPausingLive: el diálogo de publicar los lista antes de que lleguen al sitio.

Put the "name" of the call where it says NAME.

Return only that JSON or that sentence on one line, with no other text and no code fence.
