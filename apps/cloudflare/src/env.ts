export type Bindings = {
  DB: D1Database;
  /** Secreto de un solo uso para registrar a la persona organizadora; se elimina después. */
  SETUP_SECRET?: string;
  /** Secreto con el que se guardan las claves de acceso de cada integrante. Sin él, las cuentas no funcionan. */
  PASSWORD_PEPPER?: string;
};

export type Role = 'owner' | 'member';

/** Prueba de posesión ya verificada criptográficamente (todavía no autorizada). */
export type VerifiedProof = {
  deviceId: string;
  proofId: string;
  /** Hasta cuándo hay que recordar el identificador para rechazar repeticiones. */
  retainUntil: number;
};

/** Quién llama: sale siempre de la base, nunca del cuerpo de la solicitud. */
export type Caller = {
  memberId: string;
  deviceId: string;
  role: Role;
  canPublish: boolean;
  email: string;
  displayName: string | null;
};

export type Env = {
  Bindings: Bindings;
  Variables: {
    body: Uint8Array<ArrayBuffer>;
    proof: VerifiedProof;
    caller: Caller;
  };
};
