# Plantillas de email (React Email)

Ver `docs/REQUIREMENTS.md` para el contenido esperado de cada email
("Workspace listo para aprobar", "Publicación completada" y "Rollback ejecutado").

- `approval-ready-email.tsx`: workspace listo para aprobar.
- `published-email.tsx`: publicación completada.
- `rollback-email.tsx`: rollback ejecutado.
- `ga4-alert-email.tsx`: alerta de monitoreo GA4. Siempre un mensaje breve y un enlace al Monitoreo, nunca el detalle renderizado. No está en la lista de emails de `docs/REQUIREMENTS.md`; se documenta en `docs/ARCHITECTURE.md`, sección 14.
- `invitation-email.tsx`: invitación a una organización (la envía Better Auth en la versión web; no está en `docs/REQUIREMENTS.md`).
- `reset-password-email.tsx`: recuperar contraseña (la envía Better Auth en la versión web).
- `verify-email.tsx`: verificar el correo al registrarse (la envía Better Auth en la versión web).
- `change-email.tsx`: confirmar un cambio de correo (la envía Better Auth en la versión web).
