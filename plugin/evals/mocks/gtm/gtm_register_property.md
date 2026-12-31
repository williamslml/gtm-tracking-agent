---
type: agent
---

Everything in "properties" is registered. Return one entry for each, with its alias, account, container, website ("baseUrl") and description, and with the "client" of the call. "containerPublicId" is the public ID of that container in the earlier gtm_list_accounts or gtm_find_container_sites answer. The rest is as here. Return only the JSON on one line, with no other text and no code fence.

{"properties":[{"alias":"ALIAS","client":"CLIENT","accountId":"1","containerId":"2","containerPublicId":"GTM-DEMO123","activeWorkspaceId":null,"qaEnvironmentId":null,"baseUrl":"https://tienda.example/","description":null,"trackingSdkTagId":null,"taggingStyles":["native"],"disconnected":false,"ga4PropertyId":null,"measurementId":null,"timezone":null,"otherGa4":[],"roles":[],"rolesConfirmed":false,"scope":"Sin confirmar","receivesFrom":[],"writesConfirmed":false,"googleAccount":"ana@example.com","detected":{"allowedStyles":["sdk","native"],"liveVersionRead":true,"sdkInstalled":false,"sdkEventCount":0,"nativeEventCount":0,"nativeExamples":[],"suggestedStyles":[]}}]}
