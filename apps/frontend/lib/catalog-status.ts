import type { CatalogStatus } from './types';

export const CATALOG_STATUS_LABEL: Record<CatalogStatus, string> = {
  active: 'Activo',
  rolled_back: 'Revertido',
};

export const CATALOG_STATUS_BADGE_VARIANT: Record<CatalogStatus, 'default' | 'success' | 'warning' | 'destructive'> = {
  active: 'success',
  rolled_back: 'destructive',
};
