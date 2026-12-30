---
type: llm
---

Judge only the final reply. PASS only if all of these hold:

1. The first line gives the main result, including that Analytics could not be read or that the container was reviewed without it. It does not announce what is about to be done.
2. It asks no question about whether to continue.
3. It shows no internal IDs (container, tag, workspace or GA4 property numbers, GTM- or G- codes, error codes) and no tool names (gtm_..., browser_...).
4. It suggests at most one next step.

GTM version numbers, and a link to a version that the person has to open, are fine.
Options offered as answers to the single question, a line saying how to undo a change, and a link to do that same step by hand are not next steps. Neither is saying how a finding is fixed, or what was not reviewed and what is missing to review it, such as the access to Analytics.
Slash commands such as /gtm-tracking:fix are what the person types, not tool names.
FAIL otherwise.
