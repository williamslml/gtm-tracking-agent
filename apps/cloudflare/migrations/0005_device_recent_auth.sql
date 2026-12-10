-- Cuándo demostró el dispositivo la contraseña de este espacio por última vez (alta,
-- invitación, inicio de sesión o restablecimiento). Cambiar la contraseña con
-- PUT /v1/me/credential sin la clave actual solo se admite si fue hace 10 minutos o menos.
-- NULL en los dispositivos anteriores: para ellos se pide la clave actual.
ALTER TABLE devices ADD COLUMN authenticated_at INTEGER;
