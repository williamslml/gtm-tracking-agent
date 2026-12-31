/** Lectura completa de un workspace. Las guardas previas a publicar leen siempre lo actual. */
import type { tagmanager_v2 } from 'googleapis';
import type { GtmClient, GtmPropertyRecord } from '../gtm/client.js';

export interface WorkspaceEntities {
  tags: tagmanager_v2.Schema$Tag[];
  triggers: tagmanager_v2.Schema$Trigger[];
  variables: tagmanager_v2.Schema$Variable[];
  /** Solo si algún tag o alguna variable usa una plantilla. */
  templates: tagmanager_v2.Schema$CustomTemplate[];
}

type Reader = Pick<GtmClient, 'listTags' | 'listTriggers' | 'listVariables' | 'listTemplates' | 'getTemplate'>;

export async function readWorkspace(
  client: Reader,
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<WorkspaceEntities> {
  const [tags, triggers, variables] = await Promise.all([
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    client.listVariables(property, workspaceId),
  ]);
  if (![...tags, ...variables].some((item) => item.type?.startsWith('cvt_')))
    return { tags, triggers, variables, templates: [] };
  const templates = await Promise.all(
    (await client.listTemplates(property, workspaceId)).map(async (template) =>
      template.templateData || !template.templateId
        ? template
        : client.getTemplate(property, workspaceId, template.templateId)
    )
  );
  return { tags, triggers, variables, templates };
}
