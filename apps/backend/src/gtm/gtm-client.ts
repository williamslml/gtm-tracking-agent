/**
 * Clase GtmClient: envoltorio tipado sobre la API de Tag Manager v2 (sin credenciales ni scopes; esos viven en client.ts).
 */
import { tagmanager_v2 } from 'googleapis';
import type { TaggingStyle } from './tagging-style.js';
import {
  createWorkspace,
  getOrCreateDefaultWorkspace,
  getWorkspaceStatus,
  listWorkspaces,
  resolveConflict,
  syncWorkspace,
} from './api/workspaces.js';
import {
  createTag,
  createTrigger,
  createVariable,
  deleteTag,
  deleteTrigger,
  deleteVariable,
  getTag,
  getTrigger,
  getVariable,
  listBuiltInVariables,
  createBuiltInVariables,
  listTags,
  listTriggers,
  listVariables,
  updateTag,
  updateTrigger,
  updateVariable,
} from './api/entities.js';
import {
  createFolder,
  getTemplate,
  importTemplateFromGallery,
  listFolders,
  listTemplates,
  moveEntityToFolder,
} from './api/templates-folders.js';
import * as versions from './api/versions.js';
import * as accounts from './api/accounts.js';

export interface GtmPropertyRecord {
  alias: string;
  accountId: string;
  containerId: string;
  credentialsRef: string;
  activeWorkspaceId: string | null;
  qaEnvironmentId: string | null;
  /** Organización dueña de la propiedad (M1, ver drizzle/0008_default-org-and-property-links.sql) — null solo pudo pasar antes de esa migración. */
  organizationId: string | null;
  /** `publicId` real del contenedor (`GTM-XXXXXXX`) — null para propiedades registradas antes de este campo, ver comentario en db/schema.ts. */
  containerPublicId: string | null;
  /** Dominio real del sitio (obligatorio al conectar, editable después) — null solo para propiedades registradas antes de este campo. Ver comentario en db/schema.ts. */
  baseUrl: string | null;
  /** Contexto libre para "Knowledge" (ARCHITECTURE.md 12.6) — qué tipo de sitio es, a qué se dedica. Editable desde el popup de detalles (`POST .../description`). Faltaba en este tipo hasta el bug real corregido 2026-09-14 (ver `listAccessibleProperties`). */
  description: string | null;
  /** `tagId` real del tag del SDK de tracking una vez publicado — ver comentario en db/schema.ts sobre por qué "instalado" no puede depender del workspace aislado del SDK (GTM lo borra al publicar). Null hasta el primer publish exitoso. */
  trackingSdkTagId: string | null;
  /** Origen del Worker del espacio que sirve el SDK de esta propiedad (`gtm/sdk-origin.ts`); null mientras no tenga espacio asociado. */
  sdkOrigin: string | null;
  /** Estilos de etiquetado que admite (`sdk`, `native` o los dos) — ver gtm/tagging-style.ts. */
  taggingStyles: TaggingStyle[];
}

export class GtmClient {
  constructor(private readonly api: tagmanager_v2.Tagmanager) {}

  async listWorkspaces(property: GtmPropertyRecord): Promise<tagmanager_v2.Schema$Workspace[]> {
    return listWorkspaces(this.api, property);
  }

  async getOrCreateDefaultWorkspace(property: GtmPropertyRecord): Promise<string> {
    return getOrCreateDefaultWorkspace(this.api, property);
  }

  /**
   * Crea un workspace nuevo incondicionalmente (a diferencia de
   * getOrCreateDefaultWorkspace, que reutiliza uno existente) — usado por
   * el escape hatch de workspace aislado (ARCHITECTURE.md sección 5.3).
   */
  async createWorkspace(property: GtmPropertyRecord, name: string): Promise<string> {
    return createWorkspace(this.api, property, name);
  }

  // --- Concurrencia entre workspaces (ver ARCHITECTURE.md sección 9) ---

  async getWorkspaceStatus(
    property: GtmPropertyRecord,
    workspaceId: string
  ): Promise<tagmanager_v2.Schema$GetWorkspaceStatusResponse> {
    return getWorkspaceStatus(this.api, property, workspaceId);
  }

  async syncWorkspace(
    property: GtmPropertyRecord,
    workspaceId: string
  ): Promise<tagmanager_v2.Schema$SyncWorkspaceResponse> {
    return syncWorkspace(this.api, property, workspaceId);
  }

  /**
   * `entity` es el lado del conflicto que "gana" — la entidad tal como debe
   * quedar (ver ARCHITECTURE.md 9.2: entityInWorkspace si se favorece
   * 'workspace', entityInBaseVersion si se favorece 'latest'). La API de
   * GTM no toma un "conflictId" separado, resuelve el conflicto que
   * corresponda a la entidad que se le manda.
   */
  async resolveConflict(
    property: GtmPropertyRecord,
    workspaceId: string,
    entity: tagmanager_v2.Schema$Entity
  ): Promise<void> {
    return resolveConflict(this.api, property, workspaceId, entity);
  }

  async listTags(property: GtmPropertyRecord, workspaceId: string): Promise<tagmanager_v2.Schema$Tag[]> {
    return listTags(this.api, property, workspaceId);
  }

  async getTag(property: GtmPropertyRecord, workspaceId: string, tagId: string): Promise<tagmanager_v2.Schema$Tag> {
    return getTag(this.api, property, workspaceId, tagId);
  }

  async listTriggers(property: GtmPropertyRecord, workspaceId: string): Promise<tagmanager_v2.Schema$Trigger[]> {
    return listTriggers(this.api, property, workspaceId);
  }

  async listVariables(property: GtmPropertyRecord, workspaceId: string): Promise<tagmanager_v2.Schema$Variable[]> {
    return listVariables(this.api, property, workspaceId);
  }

  /**
   * Variables integradas HABILITADAS en el workspace (Page URL, Click Element…).
   * Se usan para no rechazar una referencia legítima a una integrada al validar
   * `{{...}}` en los parámetros de un tag (`assertVariableReferencesExist`).
   */
  async listBuiltInVariables(
    property: GtmPropertyRecord,
    workspaceId: string
  ): Promise<tagmanager_v2.Schema$BuiltInVariable[]> {
    return listBuiltInVariables(this.api, property, workspaceId);
  }

  /** Habilita variables integradas (Click Element, Form ID…) — ver gtm/native-triggers.ts. */
  async createBuiltInVariables(
    property: GtmPropertyRecord,
    workspaceId: string,
    types: string[]
  ): Promise<tagmanager_v2.Schema$BuiltInVariable[]> {
    return createBuiltInVariables(this.api, property, workspaceId, types);
  }

  async getTrigger(
    property: GtmPropertyRecord,
    workspaceId: string,
    triggerId: string
  ): Promise<tagmanager_v2.Schema$Trigger> {
    return getTrigger(this.api, property, workspaceId, triggerId);
  }

  async getVariable(
    property: GtmPropertyRecord,
    workspaceId: string,
    variableId: string
  ): Promise<tagmanager_v2.Schema$Variable> {
    return getVariable(this.api, property, workspaceId, variableId);
  }

  async updateTrigger(
    property: GtmPropertyRecord,
    workspaceId: string,
    triggerId: string,
    requestBody: tagmanager_v2.Schema$Trigger
  ): Promise<tagmanager_v2.Schema$Trigger> {
    return updateTrigger(this.api, property, workspaceId, triggerId, requestBody);
  }

  /**
   * Crea una variable en el workspace. Faltaba: el flujo de destinos necesita
   * variables `DataLayer - <parámetro>` (tipo `v`) para que los tags de
   * plataforma mapeen los datos del evento — hasta ahora solo se podían
   * listar, actualizar y borrar, así que el prompt del chat pedía "agregá la
   * variable que falte" sin ninguna herramienta que pudiera hacerlo.
   */
  async createVariable(
    property: GtmPropertyRecord,
    workspaceId: string,
    requestBody: tagmanager_v2.Schema$Variable
  ): Promise<tagmanager_v2.Schema$Variable> {
    return createVariable(this.api, property, workspaceId, requestBody);
  }

  /**
   * Plantillas del workspace. Son las que permiten crear tags de plataformas
   * que no son nativas de Google (Meta, TikTok, Bing/UET, Clarity): el tag
   * lleva el `type` de la plantilla instalada y sus campos propios. La
   * instalación de una plantilla de la galería (`importFromGallery`) y su
   * detección viven en `gtm/template-install.ts`.
   */
  async listTemplates(
    property: GtmPropertyRecord,
    workspaceId: string
  ): Promise<tagmanager_v2.Schema$CustomTemplate[]> {
    return listTemplates(this.api, property, workspaceId);
  }

  async getTemplate(
    property: GtmPropertyRecord,
    workspaceId: string,
    templateId: string
  ): Promise<tagmanager_v2.Schema$CustomTemplate> {
    return getTemplate(this.api, property, workspaceId, templateId);
  }

  /**
   * Instala una plantilla **oficial de la galería** en el workspace.
   * `gallerySha` fija la revisión exacta; si se omite, GTM trae la última
   * (ver docs/ARCHITECTURE.md 12.8: se importa latest y se registra el sha
   * resultante). El `acknowledgePermissions: true` es obligatorio para la API
   * — es el equivalente al "Acepto los permisos" del UI, así que quien llama
   * debe tener un consentimiento humano registrado (ver template-install.ts).
   */
  async importTemplateFromGallery(
    property: GtmPropertyRecord,
    workspaceId: string,
    gallery: { owner: string; repository: string; sha?: string }
  ): Promise<tagmanager_v2.Schema$CustomTemplate> {
    return importTemplateFromGallery(this.api, property, workspaceId, gallery);
  }

  async updateVariable(
    property: GtmPropertyRecord,
    workspaceId: string,
    variableId: string,
    requestBody: tagmanager_v2.Schema$Variable
  ): Promise<tagmanager_v2.Schema$Variable> {
    return updateVariable(this.api, property, workspaceId, variableId, requestBody);
  }

  async listFolders(property: GtmPropertyRecord, workspaceId: string): Promise<tagmanager_v2.Schema$Folder[]> {
    return listFolders(this.api, property, workspaceId);
  }

  async createFolder(
    property: GtmPropertyRecord,
    workspaceId: string,
    name: string
  ): Promise<tagmanager_v2.Schema$Folder> {
    return createFolder(this.api, property, workspaceId, name);
  }

  async moveEntityToFolder(
    property: GtmPropertyRecord,
    workspaceId: string,
    folderId: string,
    entity: { tagId?: string[]; triggerId?: string[]; variableId?: string[] }
  ): Promise<void> {
    return moveEntityToFolder(this.api, property, workspaceId, folderId, entity);
  }

  async createTag(
    property: GtmPropertyRecord,
    workspaceId: string,
    requestBody: tagmanager_v2.Schema$Tag
  ): Promise<tagmanager_v2.Schema$Tag> {
    return createTag(this.api, property, workspaceId, requestBody);
  }

  async updateTag(
    property: GtmPropertyRecord,
    workspaceId: string,
    tagId: string,
    requestBody: tagmanager_v2.Schema$Tag
  ): Promise<tagmanager_v2.Schema$Tag> {
    return updateTag(this.api, property, workspaceId, tagId, requestBody);
  }

  async deleteTag(property: GtmPropertyRecord, workspaceId: string, tagId: string): Promise<void> {
    return deleteTag(this.api, property, workspaceId, tagId);
  }

  async deleteTrigger(property: GtmPropertyRecord, workspaceId: string, triggerId: string): Promise<void> {
    return deleteTrigger(this.api, property, workspaceId, triggerId);
  }

  async deleteVariable(property: GtmPropertyRecord, workspaceId: string, variableId: string): Promise<void> {
    return deleteVariable(this.api, property, workspaceId, variableId);
  }

  async createTrigger(
    property: GtmPropertyRecord,
    workspaceId: string,
    requestBody: tagmanager_v2.Schema$Trigger
  ): Promise<tagmanager_v2.Schema$Trigger> {
    return createTrigger(this.api, property, workspaceId, requestBody);
  }

  // --- Environments (QA vía Preview real, ver ARCHITECTURE.md sección 7) ---

  /**
   * Lista los environments del contenedor. El QA reusa el environment estándar
   * `latest` en lugar de crear uno propio: crear/reauth un environment exige
   * permiso Publish en GTM, que la credencial del agente no tiene a propósito
   * (ver SECURITY.md). `latest` apunta a la última versión creada, que es justo
   * la que crea el ciclo de QA.
   */
  async listEnvironments(property: GtmPropertyRecord): Promise<tagmanager_v2.Schema$Environment[]> {
    return versions.listEnvironments(this.api, property);
  }

  /**
   * Pre-chequeo gratuito de compilación (ver ARCHITECTURE.md sección 8) —
   * no consume el workspace ni crea una versión real, a diferencia de
   * createVersion.
   */
  async quickPreview(
    property: GtmPropertyRecord,
    workspaceId: string
  ): Promise<tagmanager_v2.Schema$QuickPreviewResponse> {
    return versions.quickPreview(this.api, property, workspaceId);
  }

  // --- Versiones (Fase 5, ver ARCHITECTURE.md secciones 8.4 y 17) ---

  /** Crea una versión desde el workspace, con reintento ante envío concurrente (ver `api/versions.ts`). */
  async createVersion(
    property: GtmPropertyRecord,
    workspaceId: string,
    name: string
  ): Promise<tagmanager_v2.Schema$CreateContainerVersionResponse> {
    return versions.createVersion(this.api, property, workspaceId, name);
  }

  async getVersion(
    property: GtmPropertyRecord,
    containerVersionId: string
  ): Promise<tagmanager_v2.Schema$ContainerVersion> {
    return versions.getVersion(this.api, property, containerVersionId);
  }

  /** La versión actualmente publicada (antes de ejecutar un rollback, ver ARCHITECTURE.md 17). */
  async getLiveVersion(property: GtmPropertyRecord): Promise<tagmanager_v2.Schema$ContainerVersion> {
    return versions.getLiveVersion(this.api, property);
  }

  /**
   * Lista las versiones del contenedor. La API v2 no expone `versions.list`: el
   * listado sale de `version_headers` (mismos ids, sin el contenido).
   */
  async listVersions(property: GtmPropertyRecord): Promise<tagmanager_v2.Schema$ContainerVersionHeader[]> {
    return versions.listVersions(this.api, property);
  }

  async deleteVersion(property: GtmPropertyRecord, containerVersionId: string): Promise<void> {
    return versions.deleteVersion(this.api, property, containerVersionId);
  }

  /**
   * Crea un contenedor nuevo dentro de una cuenta de GTM ya existente (no
   * recibe GtmPropertyRecord: todavía no hay propiedad registrada). Solo se
   * invoca desde src/gtm/container-routes.ts — detalle en `api/accounts.ts`.
   */
  async createContainer(
    accountId: string,
    name: string,
    usageContext: Array<'web' | 'android' | 'ios'>
  ): Promise<{ containerId: string; publicId: string }> {
    return accounts.createContainer(this.api, accountId, name, usageContext);
  }

  /**
   * Cuentas de GTM visibles para la credencial que llama — usado por el
   * wizard de onboarding (src/gtm/onboarding-routes.ts). Detalle en `api/accounts.ts`.
   */
  async listAccounts(): Promise<Array<{ accountId: string; name: string }>> {
    return accounts.listAccounts(this.api);
  }

  /** Contenedores de una cuenta — mismo propósito que listAccounts, un nivel más abajo. */
  async listContainers(accountId: string): Promise<Array<{ containerId: string; name: string; publicId: string }>> {
    return accounts.listContainers(this.api, accountId);
  }

  /**
   * Otorga permiso Approve o Publish a una Service Account sobre un
   * contenedor puntual, fusionando con el `containerAccess` existente de esa
   * cuenta. El porqué de cada decisión (nivel `'approve'`, `accountAccess:
   * 'user'`, merge en vez de reemplazo) está en `api/accounts.ts`.
   */
  async grantContainerPermission(
    accountId: string,
    emailAddress: string,
    containerId: string,
    permission: 'approve' | 'publish'
  ): Promise<void> {
    return accounts.grantContainerPermission(this.api, accountId, emailAddress, containerId, permission);
  }

  /**
   * Contraparte de `grantContainerPermission` — le saca a una Service
   * Account el acceso a UN contenedor puntual sin tocar los demás de la misma
   * cuenta. Detalle en `api/accounts.ts`.
   */
  async revokeContainerPermission(accountId: string, emailAddress: string, containerId: string): Promise<void> {
    return accounts.revokeContainerPermission(this.api, accountId, emailAddress, containerId);
  }

  /**
   * Requiere el scope `tagmanager.publish` — solo la instancia de
   * `getPublishGtmClient()` puede llamar esto de forma efectiva. Ver
   * SECURITY.md 0/4.3: nunca se invoca sin haber verificado antes un
   * `approvalRecordId` server-side.
   */
  async publishVersion(
    property: GtmPropertyRecord,
    containerVersionId: string
  ): Promise<tagmanager_v2.Schema$PublishContainerVersionResponse> {
    return versions.publishVersion(this.api, property, containerVersionId);
  }
}
