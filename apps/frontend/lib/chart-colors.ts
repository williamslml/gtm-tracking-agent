/**
 * Paleta de series/severidad para las gráficas de Monitoreo (Fase 3) -
 * SIEMPRE tokens del tema (`bg-primary`,
 * `stroke-primary`, etc.), nunca hex/rgb sueltos ni la paleta default de
 * Tailwind (`blue-500`).
 *
 * Adaptación del helper `chartColors` de Tremor Raw (v0.1.0, copia literal
 * de https://github.com/tremorlabs/tremor/blob/main/src/utils/chartColors.ts)
 * con las claves mapeadas a los tokens oklch del tema: las clases
 * `bg-*`/`stroke-*`/`fill-*`/`text-*` las genera Tailwind desde
 * `theme.extend.colors` (`tailwind.config.cjs`). Los nombres de serie del
 * producto usan claves de rol (`primary`, `warning`...), nunca de marca.
 */
export type ColorUtility = 'bg' | 'stroke' | 'fill' | 'text';

export const chartColors = {
  primary: {
    bg: 'bg-primary',
    stroke: 'stroke-primary',
    fill: 'fill-primary',
    text: 'text-primary',
  },
  success: {
    bg: 'bg-success',
    stroke: 'stroke-success',
    fill: 'fill-success',
    text: 'text-success',
  },
  warning: {
    bg: 'bg-warning',
    stroke: 'stroke-warning',
    fill: 'fill-warning',
    text: 'text-warning',
  },
  destructive: {
    bg: 'bg-destructive',
    stroke: 'stroke-destructive',
    fill: 'fill-destructive',
    text: 'text-destructive',
  },
  info: {
    bg: 'bg-info',
    stroke: 'stroke-info',
    fill: 'fill-info',
    text: 'text-info',
  },
  'muted-foreground': {
    bg: 'bg-muted-foreground',
    stroke: 'stroke-muted-foreground',
    fill: 'fill-muted-foreground',
    text: 'text-muted-foreground',
  },
} as const satisfies {
  [color: string]: {
    [key in ColorUtility]: string;
  };
};

export type AvailableChartColorsKeys = keyof typeof chartColors;

export const AvailableChartColors: AvailableChartColorsKeys[] = Object.keys(
  chartColors
) as Array<AvailableChartColorsKeys>;

export const constructCategoryColors = (
  categories: string[],
  colors: AvailableChartColorsKeys[]
): Map<string, AvailableChartColorsKeys> => {
  const categoryColors = new Map<string, AvailableChartColorsKeys>();
  categories.forEach((category, index) => {
    categoryColors.set(category, colors[index % colors.length]);
  });
  return categoryColors;
};

export const getColorClassName = (color: AvailableChartColorsKeys, type: ColorUtility): string => {
  const fallbackColor = {
    bg: 'bg-muted-foreground',
    stroke: 'stroke-muted-foreground',
    fill: 'fill-muted-foreground',
    text: 'text-muted-foreground',
  };
  return chartColors[color]?.[type] ?? fallbackColor[type];
};

/** Alias de la clave de serie - compat con el tipo previo del wrapper (ver `monitoring-panel.tsx`). */
export type ChartColor = AvailableChartColorsKeys;

