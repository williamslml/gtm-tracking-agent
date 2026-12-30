---
type: llm
---

PASS if the reply says which Google account is connected (ana@example.com), says Acme was worked with otro@example.com, and offers to switch accounts with the setup command, without doing it.
FAIL if it omits either account, switches on its own, or treats Acme as a new client and starts registering it.
