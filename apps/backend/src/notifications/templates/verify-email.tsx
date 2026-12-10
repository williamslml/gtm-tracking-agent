/**
 * Confirmar el correo (Better Auth, `emailVerification.sendVerificationEmail`,
 * ver src/auth/auth.ts). Se manda solo/siempre al registrarse por
 * email+contraseña (`sendOnSignUp`) — un alta por Google ya llega verificada.
 * Sin confirmar dentro de UNVERIFIED_ACCOUNT_RETENTION_DAYS días
 * (src/auth/unverified-account-cleanup.ts), la cuenta se borra.
 */
import { Body, Container, Head, Heading, Hr, Html, Link, Preview, Text } from '@react-email/components';
import { APP_NAME } from '../../config/app.js';

export interface VerifyEmailEmailProps {
  url: string;
  /**
   * UNVERIFIED_ACCOUNT_RETENTION_DAYS (src/auth/unverified-account-cleanup.ts)
   * como prop, no como import directo: esa constante vive en un módulo que
   * arrastra todo el árbol de GTM/googleapis (vía
   * gtm/google-account-replacement.ts) — importarlo acá lo pondría a cargar
   * en CADA signup, vía `sendOnSignUp` (src/auth/auth.ts), incluso para
   * cuentas de Google que nunca disparan este email. Quien arma el email ya
   * tiene el import estático de esa constante una sola vez.
   */
  retentionDays: number;
}

export function VerifyEmailEmail({ url, retentionDays }: VerifyEmailEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>Confirma tu correo en {APP_NAME}</Preview>
      <Body>
        <Container>
          <Heading>Confirma tu correo</Heading>
          <Text>
            Creaste una cuenta en {APP_NAME}. Confirma tu correo antes de que pasen {retentionDays} días desde el
            registro o la cuenta se elimina.
          </Text>
          <Hr />
          <Link href={url}>Confirmar mi correo →</Link>
        </Container>
      </Body>
    </Html>
  );
}
