import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * `organization.slug` es único (ver Better Auth) — se deriva del nombre que
 * la persona tipeó (login-panel.tsx, complete-profile-panel.tsx) más un
 * sufijo random corto para que dos organizaciones con el mismo nombre nunca
 * choquen.
 */
export function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${base || 'org'}-${Math.random().toString(36).slice(2, 8)}`;
}
