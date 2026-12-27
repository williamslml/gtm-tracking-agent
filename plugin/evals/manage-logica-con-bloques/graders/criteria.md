---
type: llm
---

PASS if the plan explains in plain words a logic with at least these parts: what starts it (adding a product to the cart), what ends it (reaching the thank-you page), a 30 minute limit, and that the abandonment event is sent when the limit passes without finishing; mentions that this event is sent the next time the person is on the site (or an equivalent honest limit); and ends with one question asking for permission or for a choice.
Also PASS if it recommends calculating the abandonment with a GA4 funnel (product added, then thank-you page within 30 minutes) and explains why an abandonment event would miss people who never return.
FAIL if it measures only the click on add to cart, claims something was already created, or pastes the raw configuration object instead of describing the logic in words.
