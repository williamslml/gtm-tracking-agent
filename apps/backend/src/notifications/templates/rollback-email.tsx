/**
 * Ver ARCHITECTURE.md — este
 * aviso nunca es opcional, se envía siempre a todos los usuarios con acceso
 * a la propiedad (ver src/notifications/service.ts).
 */
import { Body, Container, Head, Heading, Html, Link, Preview, Text } from '@react-email/components';
import { APP_NAME } from '../../config/app.js';

export interface RollbackEvent {
  fromVersionId: string;
  toVersionId: string;
  rolledBackBy: string;
  rolledBackAt: Date;
}

export interface RollbackEmailProps {
  propertyAlias: string;
  rollbackDetails: RollbackEvent;
  historyUrl: string;
}

export function RollbackEmail({ propertyAlias, rollbackDetails, historyUrl }: RollbackEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>⚠️ Se revirtió una versión de {propertyAlias}</Preview>
      <Body>
        <Container>
          <Heading>
            [{APP_NAME}] ⚠️ Se revirtió una versión de {propertyAlias}
          </Heading>
          <Text>
            {rollbackDetails.rolledBackBy} revirtió {propertyAlias} de la versión #{rollbackDetails.fromVersionId} a la
            #{rollbackDetails.toVersionId} el {rollbackDetails.rolledBackAt.toLocaleString('es')}.
          </Text>
          <Link href={historyUrl}>Ver historial →</Link>
        </Container>
      </Body>
    </Html>
  );
}
