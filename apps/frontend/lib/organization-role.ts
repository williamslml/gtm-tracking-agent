import type { OrganizationRole } from '../hooks/use-my-organization-roles';
import type { PropertyRole } from './types';

export const ORGANIZATION_ROLE_LABEL: Record<OrganizationRole, string> = {
  owner: 'Propietario',
  admin: 'Administrador',
  member: 'Integrante',
};

export const ORGANIZATION_ROLE_BADGE_VARIANT: Record<OrganizationRole, 'primary' | 'default'> = {
  owner: 'primary',
  admin: 'primary',
  member: 'default',
};

export const PROPERTY_ROLE_LABEL: Record<PropertyRole, string> = {
  viewer: 'Lector',
  editor: 'Editor',
  approver: 'Aprobador',
  admin: 'Administrador',
};
