const SESSION_KEY = "prv_web_session_v1";

type Listener = () => void;
const listeners = new Set<Listener>();
let epoch = 0;

function emit() {
  for (const listener of listeners) listener();
}

export type WebSession = {
  /** Backup mailbox. Empty until one is saved. The userdata address is the username, not this email. */
  email: string;
  username?: string;
  /** True only after the server has accepted the password and the second factor. The password is never kept here. */
  hasPassword?: boolean;
  createdAt: string;
};

export function accountName(session: WebSession | null | undefined): string {
  if (!session) return "";
  return session.username?.trim() || session.email.trim();
}

export function subscribeSession(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function readSession(): WebSession | null {
  if (typeof window === "undefined") return null;
  const raw = window.sessionStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as WebSession;
  } catch {
    return null;
  }
}

export function writeSession(session: WebSession): void {
  epoch += 1;
  window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  emit();
}

export function clearSession(): void {
  epoch += 1;
  window.sessionStorage.removeItem(SESSION_KEY);
  emit();
}

function asSession(value: unknown): WebSession | null {
  if (!value || typeof value !== "object") return null;
  const row = value as { username?: unknown; email?: unknown; hasPassword?: unknown; createdAt?: unknown };
  if (typeof row.username !== "string" || row.hasPassword !== true) return null;
  return {
    username: row.username,
    email: typeof row.email === "string" ? row.email : "",
    hasPassword: true,
    createdAt: typeof row.createdAt === "string" ? row.createdAt : new Date().toISOString(),
  };
}

/** Replaces the browser marker with the server session. A password-only step does not count as signed in. */
export async function refreshSession(): Promise<WebSession | null> {
  if (typeof window === "undefined") return null;
  const seen = epoch;
  try {
    const res = await fetch("/api/auth/session", { headers: { accept: "application/json" } });
    if (epoch !== seen) return readSession();
    if (!res.ok) {
      clearSession();
      return null;
    }
    const body = (await res.json()) as { session?: unknown };
    if (epoch !== seen) return readSession();
    const session = asSession(body.session);
    if (!session) {
      clearSession();
      return null;
    }
    writeSession(session);
    return session;
  } catch {
    if (epoch !== seen) return readSession();
    clearSession();
    return null;
  }
}

export async function signOut(): Promise<void> {
  try {
    await fetch("/api/auth/logout", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: "{}",
    });
  } catch {
    // The marker below still ends the signed-in view in this browser.
  }
  clearSession();
}
