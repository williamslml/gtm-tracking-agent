/** Autorización OAuth de GTM Tracking Agent como cliente MCP: registro dinámico y PKCE. */
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { APP_NAME } from '../config/app.js';
import type { StapeServer } from './servers.js';
import { readRecord, updateRecord, type ServerCredentials } from './store.js';

/** Fuera del receptor temporal nadie escucha aquí: solo se usa al renovar un acceso ya dado. */
export const NO_REDIRECT = 'http://127.0.0.1/google/callback';

export class StoredOAuthProvider implements OAuthClientProvider {
  /** Dirección a la que hay que enviar a la persona, si el SDK la pide. */
  authorizationUrl: URL | null = null;
  /** Llave de renovación que este intento llegó a usar. */
  private usedRefreshToken?: string;

  constructor(
    private readonly server: StapeServer,
    readonly redirectUrl: string,
    private readonly stateValue?: string
  ) {}

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: APP_NAME,
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  state(): string {
    return this.stateValue ?? '';
  }

  private async read(): Promise<ServerCredentials> {
    return (await readRecord())[this.server] ?? {};
  }

  private async write(change: (credentials: ServerCredentials) => void): Promise<void> {
    await updateRecord((record) => {
      const credentials = record[this.server] ?? {};
      change(credentials);
      record[this.server] = credentials;
    });
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    return (await this.read()).clientInformation;
  }

  async saveClientInformation(clientInformation: OAuthClientInformationMixed): Promise<void> {
    await this.write((credentials) => {
      credentials.clientInformation = clientInformation;
    });
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    const { tokens } = await this.read();
    this.usedRefreshToken = tokens?.refresh_token;
    return tokens;
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    await this.write((credentials) => {
      // Se desconectó mientras se renovaba: guardarlo devolvería un acceso que la persona ya quitó.
      if (this.usedRefreshToken && !credentials.tokens) return;
      credentials.tokens = tokens;
      credentials.obtainedAt = Date.now();
      credentials.needsReconnect = false;
      delete credentials.codeVerifier;
    });
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    this.authorizationUrl = authorizationUrl;
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    await this.write((credentials) => {
      credentials.codeVerifier = codeVerifier;
    });
  }

  async codeVerifier(): Promise<string> {
    const verifier = (await this.read()).codeVerifier;
    if (!verifier) throw new Error('La autorización venció. Vuelve a conectar.');
    return verifier;
  }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    await this.write((credentials) => {
      if (scope === 'all' || scope === 'client') delete credentials.clientInformation;
      // Si otro ya renovó, la llave rechazada es la vieja: no se borra el acceso nuevo.
      const renewedElsewhere =
        scope === 'tokens' &&
        !!this.usedRefreshToken &&
        !!credentials.tokens?.refresh_token &&
        credentials.tokens.refresh_token !== this.usedRefreshToken;
      if ((scope === 'all' || scope === 'tokens') && !renewedElsewhere) {
        // Solo quien ya tenía acceso necesita «reconectar»; el resto aún no conectó.
        if (credentials.tokens) credentials.needsReconnect = true;
        delete credentials.tokens;
        delete credentials.email;
      }
      if (scope === 'all' || scope === 'verifier') delete credentials.codeVerifier;
    });
  }
}
