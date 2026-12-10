'use client';

import { useTheme } from 'next-themes';
import { Toaster as Sonner } from 'sonner';

type ToasterProps = React.ComponentProps<typeof Sonner>;

export function Toaster({ ...props }: ToasterProps) {
  const { theme = 'system' } = useTheme();

  return (
    <Sonner
      theme={theme as ToasterProps['theme']}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast: 'group toast bg-card text-card-foreground border-border shadow-none items-center justify-center',
          icon: 'shrink-0 self-center',
          // `flex: 0 1 auto` se fuerza desde globals.css (selector (0,4,0)) para
          // neutralizar el `flex: 1` que sonner 2.0.8 aplica por base al [data-content]:
          // lo que se ve acá son las clases que complementan ese fix. El texto se
          // centra dentro de la caja achicada y `min-w-0` garantiza que URLs/
          // errores largos hagan wrap al límite de esa caja sin desbordarse.
          content: 'min-w-0 flex-col text-center break-words',
          title: 'break-words',
          description: 'text-muted-foreground text-center break-words',
          actionButton: 'bg-primary text-primary-foreground',
          cancelButton: 'bg-muted text-muted-foreground',
        },
      }}
      {...props}
    />
  );
}
