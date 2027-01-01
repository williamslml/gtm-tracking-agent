/**
 * Clase GtmClient: envoltorio tipado sobre la API de Tag Manager v2 (sin credenciales ni scopes; esos viven en client.ts).
 */
import type { tagmanager_v2 } from 'googleapis';
import type { TaggingStyle } from './tagging-style.js';
import {
  createWorkspace,
  deleteWorkspace,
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
  revertEntity,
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

export interface OtherGa4 {
  propertyId: string;
  measurementId: string | null;
}

export interface GtmPropertyRecord {
  alias: string;
  /** Carpeta de notas a la que pertenece. */
  client: string;
  accountId: string;
  containerId: string;
  activeWorkspaceId: string | null;
  /** `publicId` del contenedor (`GTM-XXXXXXX`). */
  containerPublicId: string | null;
  baseUrl: string | null;
  description: string | null;
  /** Estilos de etiquetado que admite (`sdk`, `native` o los dos). */
  taggingStyles: TaggingStyle[];
  disconnected: boolean;
  ga4PropertyId: string | null;
  measurementId: string | null;
  timezone: string | null;
  otherGa4: OtherGa4[];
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
   * Crea un workspace nuevo sin condiciones, a diferencia de getOrCreateDefaultWorkspace, que reutiliza uno
   * existente. Lo usa el workspace aislado.
   */
  async createWorkspace(property: GtmPropertyRecord, name: string): Promise<string> {
    return createWorkspace(this.api, property, name);
  }

  async deleteWorkspace(property: GtmPropertyRecord, workspaceId: string): Promise<void> {
    return deleteWorkspace(this.api, property, workspaceId);
  }

  // --- Concurrencia entre workspaces ---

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
   * `entity` es el lado del conflicto que "gana", tal como debe quedar: entityInWorkspace si se favorece
   * 'workspace', entityInBaseVersion si se favorece 'latest'. La API de GTM no recibe un "conflictId":
   * resuelve el conflicto de la entidad que se le manda.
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
   * Crea una variable en el workspace. Los tags de plataforma leen los datos del evento con variables
   * `DataLayer - <parámetro>` (tipo `v`).
   */
  async createVariable(
    property: GtmPropertyRecord,
    workspaceId: string,
    requestBody: tagmanager_v2.Schema$Variable
  ): Promise<tagmanager_v2.Schema$Variable> {
    return createVariable(this.api, property, workspaceId, requestBody);
  }

  async updateVariable(
    property: GtmPropertyRecord,
    workspaceId: string,
    variableId: string,
    requestBody: tagmanager_v2.Schema$Variable
  ): Promise<tagmanager_v2.Schema$Variable> {
    return updateVariable(this.api, property, workspaceId, variableId, requestBody);
  }

  /** Deja un tag, trigger o variable como en la última versión. */
  async revertEntity(
    property: GtmPropertyRecord,
    workspaceId: string,
    type: 'tag' | 'trigger' | 'variable',
    id: string,
    fingerprint: string | undefined
  ): Promise<void> {
    return revertEntity(this.api, property, workspaceId, type, id, fingerprint);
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
   * Instala una plantilla **de la galería** en el workspace. `gallerySha` fija la revisión exacta; si se
   * omite, GTM trae la última y se registra el sha resultante. La API exige `acknowledgePermissions: true`,
   * que equivale a «Acepto los permisos» en la interfaz, así que quien llama debe tener un consentimiento
   * humano registrado (ver template-install.ts).
   */
  async importTemplateFromGallery(
    property: GtmPropertyRecord,
    workspaceId: string,
    gallery: { owner: string; repository: string; sha?: string }
  ): Promise<tagmanager_v2.Schema$CustomTemplate> {
    return importTemplateFromGallery(this.api, property, workspaceId, gallery);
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

  // --- Environments ---

  /**
   * Lista los environments del contenedor. El QA reusa el environment estándar
   * `latest` en lugar de crear uno propio: crear/reauth un environment exige
   * permiso Publish en GTM, que el plugin no usa a propósito
   * (ver SECURITY.md). `latest` apunta a la última versión creada, que es justo
   * la que crea el ciclo de QA.
   */
  async listEnvironments(property: GtmPropertyRecord): Promise<tagmanager_v2.Schema$Environment[]> {
    return versions.listEnvironments(this.api, property);
  }

  /** Comprobación de compilación. No consume el workspace ni crea una versión, a diferencia de createVersion. */
  async quickPreview(
    property: GtmPropertyRecord,
    workspaceId: string
  ): Promise<tagmanager_v2.Schema$QuickPreviewResponse> {
    return versions.quickPreview(this.api, property, workspaceId);
  }

  // --- Versiones ---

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

  /** La versión publicada ahora. */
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

  async listAccounts(): Promise<Array<{ accountId: string; name: string }>> {
    return accounts.listAccounts(this.api);
  }

  /** Contenedores de una cuenta — mismo propósito que listAccounts, un nivel más abajo. */
  async listContainers(accountId: string): Promise<Array<{ containerId: string; name: string; publicId: string }>> {
    return accounts.listContainers(this.api, accountId);
  }
}
