export type UserIdentity = { id: string; userName: string; role: "admin" | "user"; email?: string | null; emailVerified?: boolean };
export type UserSession = { user: UserIdentity | null; enabled: boolean; publicWeb: boolean; host: boolean; registrationEnabled: boolean };
export type UserRequest = <T>(config: {
  method: "GET" | "POST";
  url: string;
  data?: unknown;
  params?: Record<string, string>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}) => Promise<T>;
