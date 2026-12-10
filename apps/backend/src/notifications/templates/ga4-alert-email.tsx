/**
 * Monitoreo GA4, Fase 4 (ancla 7 y D9 — decisión
 * explícita del usuario 2026-09-12): este correo es SIEMPRE un mensaje
 * breve, nunca un reporte renderizado. Nada de tabla de eventos, KPIs ni
 * tendencia acá — eso solo se ve en la app, con sesión iniciada y ACL, en el
 * dashboard de Monitoreo. Mismo criterio de brevedad que ya usa
 * `rollback-email.tsx` (mensaje + un solo link), nunca el de
 * `approval-ready-email.tsx` (que sí lista detalle).
 */
import { Body, Container, Head, Heading, Html, Link, Preview, Text } from '@react-email/components';
import { APP_NAME } from '../../config/app.js';

export type Ga4AlertSeverity = 'critical' | 'attention' | 'growth';

/** Única fuente del texto en español de cada severidad para este correo — el asunto y el cuerpo lo reusan, nunca dos copias. */
export const GA4_ALERT_SEVERITY_LABEL: Record<Ga4AlertSeverity, string> = {
  critical: 'un evento fallido',
  attention: 'un evento degradado',
  growth: 'una subida inusual',
};

export interface Ga4AlertEmailProps {
  propertyAlias: string;
  eventName: string;
  severity: Ga4AlertSeverity;
  monitoringUrl: string;
}

export function Ga4AlertEmail({ propertyAlias, eventName, severity, monitoringUrl }: Ga4AlertEmailProps) {
  const label = GA4_ALERT_SEVERITY_LABEL[severity];
  return (
    <Html>
      <Head />
      <Preview>{`${propertyAlias}: se detectó ${label} (${eventName})`}</Preview>
      <Body>
        <Container>
          <Heading>
            [{APP_NAME}] {propertyAlias}: se detectó {label}
          </Heading>
          <Text>
            El evento "{eventName}" necesita revisión en {propertyAlias}.
          </Text>
          <Link href={monitoringUrl}>Ver en Monitoreo →</Link>
        </Container>
      </Body>
    </Html>
  );
}
