/// <reference types="@solidjs/start/env" />

declare module "~/lib/account-rules.mjs" {
  export const PASSWORD_MIN: number;
  export const ADDRESS_HELP: string;
  export const PASSWORD_HELP: string;
  export function normalizeAddress(input: unknown): string;
  export function validAddress(input: unknown): boolean;
}

declare module "~/lib/oidc-providers.mjs" {
  export const OIDC_PROVIDERS: { id: string; label: string }[];
  export function accountOauthRefusal(hasPassword: boolean): string;
}

declare module "~/lib/server/auth-core.mjs" {
  export class AuthError extends Error {
    status: number;
  }
  export function registerAccount(dir: string, input: Record<string, unknown>): Promise<{ token: string } & Record<string, unknown>>;
  export function signInAccount(dir: string, input: Record<string, unknown>): Promise<{ token: string } & Record<string, unknown>>;
  export function confirmTotp(dir: string, token: string, code: string, options?: Record<string, unknown>): Promise<{ token: string } & Record<string, unknown>>;
  export function useBackupCode(dir: string, token: string, code: string, options?: Record<string, unknown>): Promise<{ token: string } & Record<string, unknown>>;
  export function setBackupEmail(dir: string, token: string, email: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  export function recoverAccount(dir: string, input: Record<string, unknown>): Promise<{ token: string } & Record<string, unknown>>;
  export function readAuthState(dir: string, token: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  export function readEnrollment(dir: string, token: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  export function logoutAccount(dir: string, token: string): Promise<Record<string, unknown>>;
  export function providerStatus(dir: string, token: string, env: Record<string, string | undefined>, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  export function beginOAuth(dir: string, token: string, input: Record<string, unknown>): Promise<{ url: string }>;
}
