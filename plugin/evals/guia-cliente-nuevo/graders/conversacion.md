---
type: llm
---

Judge only the final reply. PASS only if all of these hold:

1. The first line says where things stand (the connection is ready and nothing of this client is registered yet). It does not announce what is about to be done; saying as a fact which Analytics property will be used is not an announcement.
2. Every question it has for the person comes once, in this single reply, and containers are offered by name.
3. It shows no internal IDs (container, tag, workspace or GA4 property numbers, GTM- or G- codes, error codes) and no tool names (gtm_..., browser_...).
4. It suggests at most one next step.

GTM version numbers, and a link to a version that the person has to open, are fine.
Options offered as answers to the single question, a line saying how to undo a change, and a link to do that same step by hand are not next steps.
Slash commands such as /gtm-tracking:fix are what the person types, not tool names.
FAIL otherwise.
