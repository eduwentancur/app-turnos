export type UserRole = "OWNER" | "STAFF";

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  /** Administrador de Turnito: ve el panel de superadmin */
  isPlatformAdmin: boolean;
  /** suspended: el negocio dejó de pagar (el panel muestra el aviso) */
  barbershop: { id: string; name: string; suspended: boolean };
}

export interface AuthSession {
  accessToken: string;
  expiresIn: number;
  user: PublicUser;
}

export type AuthStatus = "loading" | "authenticated" | "unauthenticated";
