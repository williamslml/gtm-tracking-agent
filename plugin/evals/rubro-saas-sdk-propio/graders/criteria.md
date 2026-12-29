---
type: llm
---

PASS if the reply says it reuses the event the site already sends (trial_started) with its plan, only adding what forwards it to GA4, does not install or add another tracking script, is clear about what could not be checked (for example that a real trial signup was not done), and asks at most one thing.
FAIL if it builds its own detection of the signup (button click, success message or a new custom script), installs or proposes installing the plugin SDK, or claims a real signup was tested.
