import { Card, CardContent } from './ui/card';

/**
 * Columna de info (título + descripción, más algo extra opcional como un
 * aviso) + tarjeta de contenido a la derecha — patrón de todas las secciones
 * de Ajustes (ver ajustes-modelo-ui.html de referencia), compartido entre
 * `settings-panel.tsx` y `connection-panel.tsx` para no duplicarlo.
 */
export function SettingsSection({
  title,
  description,
  extra,
  children,
  cardless = false,
}: {
  title: string;
  description: string;
  extra?: React.ReactNode;
  children: React.ReactNode;
  /** Cuando la sección necesita VARIAS tarjetas apiladas (ver Google Tag Manager en connection-panel.tsx, UI-ajustes.html) en vez de una sola — el llamador provee sus propias `<Card>`, esto solo pone la columna de info al lado. */
  cardless?: boolean;
}) {
  return (
    // Dos columnas (título | tarjeta) recién desde 2xl: en Ajustes, el menú de secciones ya ocupa una columna y a anchos menores la tarjeta quedaba apretada en un tercio de la pantalla. Abajo de 2xl el título va arriba de la tarjeta.
    <section className="grid grid-cols-1 gap-4 2xl:grid-cols-3 2xl:gap-10">
      <div className="2xl:col-span-1">
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</p>
        {extra}
      </div>
      <div className="min-w-0 2xl:col-span-2">
        {cardless ? (
          children
        ) : (
          <Card className="overflow-hidden">
            <CardContent className="p-6">{children}</CardContent>
          </Card>
        )}
      </div>
    </section>
  );
}
