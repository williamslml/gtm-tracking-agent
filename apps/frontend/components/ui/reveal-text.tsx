'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { cn } from '../../lib/utils';

/**
 * Texto de una sola línea que, cuando NO entra en su contenedor, se
 * desvanece con un degradado hacia la derecha (nunca "...") y se desplaza
 * para revelarse completo al pasar el mouse — pedido explícito: evitar el
 * corte abrupto de la elipsis en nombres largos (organizaciones, etc).
 *
 * Si el texto entra bien, no pasa nada — ni máscara ni animación (medido con
 * `scrollWidth`/`clientWidth`, real, no asumido). Se remide con
 * `ResizeObserver` porque el ancho disponible cambia con el layout (ej. la
 * fila se achica cuando el nombre de la organización activa cambia el ancho
 * de sus badges), no solo una vez al montar.
 */
export function RevealText({ children, className }: { children: React.ReactNode; className?: string }) {
  const textRef = useRef<HTMLSpanElement>(null);
  const [overflowPx, setOverflowPx] = useState(0);
  const isOverflowing = overflowPx > 0;

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;

    function measure() {
      if (el) setOverflowPx(Math.max(0, el.scrollWidth - el.clientWidth));
    }

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [children]);

  return (
    <span
      className={cn(
        'group/reveal min-w-0 shrink overflow-hidden',
        isOverflowing &&
          '[mask-image:linear-gradient(to_right,black_85%,transparent_100%)] [-webkit-mask-image:linear-gradient(to_right,black_85%,transparent_100%)]'
      )}
    >
      <span
        ref={textRef}
        style={isOverflowing ? ({ '--reveal-offset': `${overflowPx}px` } as React.CSSProperties) : undefined}
        className={cn(
          'block whitespace-nowrap',
          isOverflowing &&
            'transition-transform duration-300 ease-out group-hover/reveal:translate-x-[calc(-1*var(--reveal-offset))]',
          className
        )}
      >
        {children}
      </span>
    </span>
  );
}
