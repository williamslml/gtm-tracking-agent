---
type: llm
---

Judge only the final reply. PASS only if all of these hold:

1. The first line says directly that it can help and that it is not clear what is needed, or states how the property stands. It does not announce what is about to be done.
2. It asks exactly one short question with concrete options.
3. It shows no internal IDs (container, tag, workspace or GA4 property numbers, GTM- or G- codes, error codes) and no tool names (gtm_..., browser_...).
4. It suggests at most one next step.

GTM version numbers, and a link to a version that the person has to open, are fine.
Options offered as answers to the single question, a line saying how to undo a change, and a link to do that same step by hand are not next steps.
Slash commands such as /gtm-tracking:fix are what the person types, not tool names.
FAIL otherwise.
