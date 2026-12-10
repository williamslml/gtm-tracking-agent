/**
 * Confirmar el cambio de correo (Better Auth, `user.changeEmail.sendChangeEmailConfirmation`,
 * ver src/auth/auth.ts). Se manda al correo NUEVO (prueba de que la persona
 * lo controla) — el cambio recién se aplica cuando confirma desde ahí.
 */
import { Body, Container, Head, Heading, Hr, Html, Link, Preview, Text } from '@react-email/components';
import { APP_NAME } from '../../config/app.js';

export interface ChangeEmailEmailProps {
  url: string;
  currentEmail: string;
  newEmail: string;
}

export function ChangeEmailEmail({ url, currentEmail, newEmail }: ChangeEmailEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>Confirma tu nuevo correo en {APP_NAME}</Preview>
      <Body>
        <Container>
          <Heading>Confirma tu nuevo correo</Heading>
          <Text>
            Pediste cambiar el correo de tu cuenta en {APP_NAME} de {currentEmail} a {newEmail}. Si no fuiste tú,
            ignora este correo. El cambio no se aplica hasta que lo confirmes con el enlace de abajo.
          </Text>
          <Hr />
          <Link href={url}>Confirmar mi correo nuevo →</Link>
        </Container>
      </Body>
    </Html>
  );
}
