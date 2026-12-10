/**
 * Aviso de que un evento publicado dejó de funcionar en el sitio (validación
 * en vivo del Catálogo). Mismo criterio que `ga4-alert-email.tsx`: mensaje
 * breve con el motivo y un solo enlace al Catálogo, donde están la evidencia
 * y la acción «Corregir». Nunca un reporte.
 */
import { Body, Container, Head, Heading, Html, Link, Preview, Text } from '@react-email/components';
import { APP_NAME } from '../../config/app.js';

export interface ValidationFailedEmailProps {
  propertyAlias: string;
  eventName: string;
  reason: string;
  catalogUrl: string;
}

export function ValidationFailedEmail({ propertyAlias, eventName, reason, catalogUrl }: ValidationFailedEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>{`${propertyAlias}: el evento ${eventName} falló`}</Preview>
      <Body>
        <Container>
          <Heading>
            [{APP_NAME}] {propertyAlias}: el evento "{eventName}" falló
          </Heading>
          <Text>{reason}</Text>
          <Text>Puedes revisar la evidencia y corregirlo desde el Catálogo.</Text>
          <Link href={catalogUrl}>Abrir en el Catálogo →</Link>
        </Container>
      </Body>
    </Html>
  );
}
