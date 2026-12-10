/**
 * Ver ARCHITECTURE.md.
 */
import { Body, Container, Head, Heading, Html, Preview, Text } from '@react-email/components';
import { APP_NAME } from '../../config/app.js';

export interface PublishedEmailProps {
  propertyAlias: string;
  containerVersionId: string;
  publishedAt: Date;
}

export function PublishedEmail({ propertyAlias, containerVersionId, publishedAt }: PublishedEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>Se publicó una versión de {propertyAlias}</Preview>
      <Body>
        <Container>
          <Heading>
            [{APP_NAME}] Se publicó una versión de {propertyAlias}
          </Heading>
          <Text>
            La versión #{containerVersionId} de {propertyAlias} se publicó el {publishedAt.toLocaleString('es')}.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
