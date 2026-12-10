/**
 * Invitación a una organización (Better Auth, plugin `organization`, ver
 * src/auth/auth.ts). Reemplaza al magic link como mecanismo de alta de
 * usuarios nuevos que no crean su propia organización — quien recibe este
 * email todavía puede no tener cuenta, completa nombre de usuario/contraseña
 * al aceptar (ver apps/frontend/app/accept-invitation).
 */
import { Body, Container, Head, Heading, Hr, Html, Link, Preview, Text } from '@react-email/components';
import { APP_NAME } from '../../config/app.js';

export interface InvitationEmailProps {
  url: string;
  organizationName: string;
  inviterEmail: string;
}

export function InvitationEmail({ url, organizationName, inviterEmail }: InvitationEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>
        Te invitaron a unirte a {organizationName} en {APP_NAME}
      </Preview>
      <Body>
        <Container>
          <Heading>Te invitaron a {organizationName}</Heading>
          <Text>
            {inviterEmail} te invitó a unirte a <strong>{organizationName}</strong> en {APP_NAME}. Haz clic para
            completar tu registro y entrar.
          </Text>
          <Hr />
          <Link href={url}>Unirme a {organizationName} →</Link>
        </Container>
      </Body>
    </Html>
  );
}
