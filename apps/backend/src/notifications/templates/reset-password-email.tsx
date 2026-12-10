/**
 * Recuperar contraseña (Better Auth, `emailAndPassword.sendResetPassword`,
 * ver src/auth/auth.ts). Mismo patrón que magic-link-email.tsx.
 */
import { Body, Container, Head, Heading, Hr, Html, Link, Preview, Text } from '@react-email/components';
import { APP_NAME } from '../../config/app.js';

export interface ResetPasswordEmailProps {
  url: string;
}

export function ResetPasswordEmail({ url }: ResetPasswordEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>Recuperar tu contraseña de {APP_NAME}</Preview>
      <Body>
        <Container>
          <Heading>Recuperar tu contraseña</Heading>
          <Text>
            Pediste restablecer tu contraseña en {APP_NAME}. Si no fuiste tú, ignora este correo y tu contraseña
            actual seguirá funcionando. El enlace vence a los pocos minutos y solo funciona una vez.
          </Text>
          <Hr />
          <Link href={url}>Elegir una contraseña nueva →</Link>
        </Container>
      </Body>
    </Html>
  );
}
