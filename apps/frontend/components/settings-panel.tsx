'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AiModelSection, ConnectionPanel } from './connection-panel';
import { GoogleConnectionPanel } from './google-connection-panel';
import { TagPlacementPolicyCard } from './tag-placement-policy-card';
import { NotificationPreferencesPanel } from './notification-preferences-panel';
import { MembersPanel } from './members-panel';
import { SettingsSection } from './settings-section';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { APP_NAME } from '../lib/app-name';
import { DesktopSpacesPanel } from './desktop-home-panel';
import { useDemoMode } from '../hooks/use-demo-mode';
import { PageContainer, PageHeader } from './page-layout';

/**
 * Sin header en ninguna pantalla (pedido explícito). Tema y cuenta se
 * sacaron de acá (ya no hay tab "Cuenta") y viven en el sidebar
 * (`user-menu.tsx`, pedido explícito, ver Sidebar-plantilla.htm) — Ajustes
 * queda solo para configuración de la organización/propiedad, no de la
 * sesión personal. Nav vertical en vez de tabs horizontales (rediseño
 * pedido explícito, ver ajustes-modelo-ui.html de referencia) — misma
 * navegación por teclado/roles de antes, solo reacomodada con TabsList en
 * columna.
 */
const SECTIONS = [
  { value: 'connection', label: 'Conexión' },
  { value: 'notifications', label: 'Notificaciones' },
  { value: 'members', label: 'Integrantes' },
] as const;

export function SettingsPanel() {
  // `null` mientras no se sabe el entorno: montar la versión web un instante en
  // escritorio disparaba consultas de la sesión web que ahí no existe.
  const [isDesktop, setIsDesktop] = useState<boolean | null>(null);
  const { isDemoMode } = useDemoMode();
  const [activeSection, setActiveSection] = useState('connection');
  const searchParams = useSearchParams();

  useEffect(() => {
    const desktop = window.desktopBridge?.isDesktop === true;
    setIsDesktop(desktop);
    if (desktop && searchParams.get('section') === 'spaces') setActiveSection('members');
  }, [searchParams]);

  return (
    <PageContainer id="settings-panel" testId="settings-panel" width="default" className="gap-10">
      <PageHeader
        title={`Ajustes de ${APP_NAME}`}
        description={
          isDesktop
            ? 'Administra las conexiones y los espacios donde colaboras con otras personas.'
            : 'Administra las conexiones y los permisos generales de tu organización.'
        }
      />

        <Tabs value={activeSection} onValueChange={setActiveSection} className="flex flex-1 flex-col gap-8 lg:flex-row lg:gap-12">
          <TabsList
            aria-label="Secciones de ajustes"
            className="flex h-auto w-full shrink-0 flex-row gap-1 overflow-x-auto bg-transparent p-0 lg:sticky lg:top-6 lg:w-56 lg:flex-col lg:self-start lg:overflow-visible"
          >
            {SECTIONS.map((section) => (
              <TabsTrigger
                key={section.value}
                value={section.value}
                className="group flex min-w-max flex-1 items-center justify-between whitespace-nowrap rounded-lg border border-transparent px-4 py-2.5 text-left text-sm font-medium text-muted-foreground data-[state=active]:border-border data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-sm lg:w-full lg:flex-none"
              >
                {section.label}
                {/* Indicador de sección activa — mismo punto que la referencia (ajustes-modelo-ui.html), acá con el token de tema en vez de un hex fijo. */}
                <span className="hidden h-1.5 w-1.5 shrink-0 rounded-full bg-primary group-data-[state=active]:block" />
              </TabsTrigger>
            ))}
          </TabsList>

          <div className="min-w-0 flex-1 space-y-12 pb-20">
            <TabsContent value="connection" className="mt-0 space-y-12">
              {isDesktop === null ? null : isDesktop && !isDemoMode ? (
                <>
                  <AiModelSection />
                  <GoogleConnectionPanel />
                  <TagPlacementPolicyCard />
                </>
              ) : (
                <ConnectionPanel />
              )}
            </TabsContent>

            <TabsContent value="notifications" className="mt-0">
              <SettingsSection
                title="Notificaciones"
                description="Elige cuándo avisarte por correo sobre lo que pasa en tus propiedades."
              >
                <NotificationPreferencesPanel />
              </SettingsSection>
            </TabsContent>

            <TabsContent value="members" className="mt-0">
              {/* En el sandbox no se tocan los espacios reales: se muestra la versión de ejemplo. */}
              {isDesktop === null ? null : isDesktop && !isDemoMode ? (
                <SettingsSection
                  title="Integrantes"
                  description="Invita a personas, únete a otros espacios y administra quién tiene acceso a cada equipo."
                >
                  <DesktopSpacesPanel />
                </SettingsSection>
              ) : (
                <SettingsSection
                  title="Integrantes"
                  description="Invita personas a la organización y asigna qué puede hacer cada una en cada propiedad."
                >
                  <MembersPanel />
                </SettingsSection>
              )}
            </TabsContent>
          </div>
        </Tabs>
    </PageContainer>
  );
}
