/**
 * Ver ARCHITECTURE.md.
 */
import { Body, Container, Head, Heading, Hr, Html, Link, Preview, Text } from '@react-email/components';
import { APP_NAME } from '../../config/app.js';

export interface QASummary {
  /** Nombres de eventos que pasaron QA y quedaron aprobados. */
  approved: string[];
  /** Nombres de eventos que quedaron en revisión humana. */
  inReview: string[];
}

export interface ApprovalReadyEmailProps {
  propertyAlias: string;
  summary: QASummary;
  approvalPanelUrl: string;
}

export function ApprovalReadyEmail({ propertyAlias, summary, approvalPanelUrl }: ApprovalReadyEmailProps) {
  const total = summary.approved.length + summary.inReview.length;
  const summaryLine = `${total} cambio${total === 1 ? '' : 's'} de ${propertyAlias} listo${total === 1 ? '' : 's'} para revisar`;
  return (
    <Html>
      <Head />
      <Preview>{summaryLine}</Preview>
      <Body>
        <Container>
          <Heading>
            [{APP_NAME}] {summaryLine}
          </Heading>
          {summary.approved.map((name) => (
            <Text key={name}>✅ {name}: aprobado</Text>
          ))}
          {summary.inReview.map((name) => (
            <Text key={name}>⚠️ {name}: en revisión, mira el detalle en Aprobación</Text>
          ))}
          <Hr />
          <Link href={approvalPanelUrl}>Revisar y aprobar →</Link>
        </Container>
      </Body>
    </Html>
  );
}
