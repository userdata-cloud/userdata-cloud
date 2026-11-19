export type PublicSession = {
  username: string;
  email: string;
  hasPassword: true;
  createdAt: string;
};

export type ProviderButton = {
  id: string;
  label: string;
  enabled: boolean;
  reason: string;
};

export type AuthBody = {
  error?: string;
  url?: string;
  ok?: boolean;
  step?: "recovery" | "enroll" | "totp";
  address?: string;
  recoveryKey?: string;
  totpSecret?: string;
  otpauthUrl?: string;
  backupCodes?: string[];
  session?: PublicSession | null;
  note?: string;
  providers?: ProviderButton[];
  unknown?: { enabled: boolean; reason: string };
};

export type AuthResult = {
  ok: boolean;
  status: number;
  data: AuthBody;
};

async function read(res: Response): Promise<AuthBody> {
  try {
    return (await res.json()) as AuthBody;
  } catch {
    return { error: "The sign-in service sent a response this page could not read. Try again." };
  }
}

export async function authGet(action: string): Promise<AuthResult> {
  const res = await fetch(`/api/auth/${action}`, { headers: { accept: "application/json" } });
  return { ok: res.ok, status: res.status, data: await read(res) };
}

export async function authPost(action: string, body: Record<string, unknown> = {}): Promise<AuthResult> {
  const res = await fetch(`/api/auth/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  return { ok: res.ok, status: res.status, data: await read(res) };
}
