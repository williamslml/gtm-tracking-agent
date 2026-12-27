---
type: fixed
---

{"tags": [{"entityType": "tag", "entityId": "1", "name": "GA4 base", "raw": {"tagId": "1", "type": "googtag", "firingTriggerId": ["2147479573"], "parameter": [{"type": "template", "key": "tagId", "value": "G-DEMO12345"}]}}, {"entityType": "tag", "entityId": "32", "name": "GA4 Clic en Cotizar", "raw": {"tagId": "32", "type": "gaawe", "firingTriggerId": ["30"], "parameter": [{"type": "template", "key": "eventName", "value": "cotizar_click"}, {"type": "template", "key": "measurementIdOverride", "value": "G-DEMO12345"}]}}], "triggers": [{"entityType": "trigger", "entityId": "30", "name": "Clic en Cotizar", "raw": {"triggerId": "30", "type": "click", "filter": [{"type": "cssSelector", "parameter": [{"type": "template", "key": "arg0", "value": "{{Click Element}}"}, {"type": "template", "key": "arg1", "value": "header a.cotizar, header a.cotizar *"}]}]}}], "variables": []}
