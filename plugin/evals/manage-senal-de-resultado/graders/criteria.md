---
type: llm
---

PASS if the reply says the recharge is counted from a result on the site (success notice, balance going up, or payment response) and not from the click on Pagar.
These are fine: saying that it was tested with a simulated payment, asking how to test without a real charge, and closing a question that has something to decide with "¿Sigo así?".
FAIL if it counts the click on Pagar, asks only for permission to go ahead with nothing to decide, or says that a real payment was made.
