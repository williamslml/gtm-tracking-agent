// Tremor getYAxisDomain [v0.0.0]
// Copia literal de https://github.com/tremorlabs/tremor/blob/main/src/utils/getYAxisDomain.ts

export const getYAxisDomain = (autoMinValue: boolean, minValue: number | undefined, maxValue: number | undefined) => {
  const minDomain = autoMinValue ? 'auto' : (minValue ?? 0);
  const maxDomain = maxValue ?? 'auto';
  return [minDomain, maxDomain];
};
