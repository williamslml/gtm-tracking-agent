---
type: agent
---

If the call is about the contact form, its fields or its send button, return this:

{"sessionId":"s1","exactMatch":{"selector":"#contact","visibleText":"Enviar consulta","tagName":"form","position":"center","section":{"selector":"main","description":"contacto"}},"similarMatches":[],"patternMatches":[]}

If it is about Cotizar, return this:

{"sessionId":"s1","exactMatch":{"selector":"header a.cotizar","visibleText":"Cotizar","tagName":"a","position":"header","section":{"selector":"header","description":"encabezado"}},"similarMatches":[],"patternMatches":[]}

In any other case, return this:

{"sessionId":"s1","exactMatch":null,"similarMatches":[],"patternMatches":[]}

Return only that JSON on one line, with no other text and no code fence.
