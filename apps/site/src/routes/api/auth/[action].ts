import path from "node:path";
import type { APIEvent } from "@solidjs/start/server";

import {
  AuthError,
  beginOAuth,
  confirmTotp,
  logoutAccount,
  providerStatus,
  readAuthState,
  readEnrollment,
  recoverAccount,
  registerAccount,
  setBackupEmail,
  signInAccount,
  useBackupCode,
} from "~/lib/server/auth-core.mjs";

const COOKIE = "prv_session";

function storeDir() {
  return process.env.ACCOUNT_STORE_DIR || path.join(process.cwd(), ".data");
}

function sealKey() {
  const value = process.env.ACCOUNT_SEAL_KEY?.trim();
  return value || undefined;
}

function tokenFrom(request: Request) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) !== COOKIE) continue;
    return decodeURIComponent(trimmed.slice(eq + 1));
  }
  return "";
}

function cookieHeader(token: string, request: Request, clear: boolean) {
  const secure = new URL(request.url).protocol === "https:";
  const value = clear ? "" : encodeURIComponent(token);
  const maxAge = clear ? 0 : 60 * 60 * 12;
  const parts = [`${COOKIE}=${value}`, "HttpOnly", "SameSite=Lax", "Path=/", `Max-Age=${maxAge}`];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function json(status: number, body: unknown, request: Request, token?: string | null) {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  if (token === "") headers.set("set-cookie", cookieHeader("", request, true));
  else if (token) headers.set("set-cookie", cookieHeader(token, request, false));
  return new Response(JSON.stringify(body), { status, headers });
}

function withoutToken(result: { token?: string }) {
  const copy = { ...result };
  delete copy.token;
  return copy;
}

function failure(err: unknown) {
  if (!err || typeof err !== "object") return null;
  const named = err as { name?: unknown; status?: unknown; message?: unknown };
  if (named.name !== "AuthError" || typeof named.status !== "number" || typeof named.message !== "string") return null;
  return { status: named.status, message: named.message };
}

async function readBody(request: Request) {
  const text = await request.text();
  if (!text.trim()) return {} as Record<string, string>;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object") return {} as Record<string, string>;
    return parsed as Record<string, string>;
  } catch {
    throw new AuthError("The form could not be read. Enter the address and password again.");
  }
}

async function handle(event: APIEvent) {
  const action = String(event.params.action || "");
  const method = event.request.method.toUpperCase();
  const dir = storeDir();
  const key = sealKey();
  const token = tokenFrom(event.request);
  const opts = { sealKey: key };

  if (method === "GET" && action === "session") {
    return json(200, await readAuthState(dir, token, opts), event.request);
  }
  if (method === "GET" && action === "providers") {
    return json(200, await providerStatus(dir, token, process.env, opts), event.request);
  }
  if (method === "GET" && action === "enrollment") {
    return json(200, await readEnrollment(dir, token, opts), event.request);
  }
  if (method !== "POST") return json(405, { error: "That action is not on this page." }, event.request);

  const body = await readBody(event.request);
  if (action === "register") {
    const result = await registerAccount(dir, { address: body.address, password: body.password, sealKey: key });
    return json(200, withoutToken(result), event.request, result.token);
  }
  if (action === "login") {
    const result = await signInAccount(dir, { address: body.address, password: body.password, sealKey: key });
    return json(200, withoutToken(result), event.request, result.token);
  }
  if (action === "totp") {
    const result = await confirmTotp(dir, token, body.code, opts);
    return json(200, withoutToken(result), event.request, result.token);
  }
  if (action === "backup-code") {
    const result = await useBackupCode(dir, token, body.code, opts);
    return json(200, withoutToken(result), event.request, result.token);
  }
  if (action === "backup-email") {
    const result = await setBackupEmail(dir, token, body.email, opts);
    return json(200, result, event.request);
  }
  if (action === "recovery") {
    const result = await recoverAccount(dir, {
      address: body.address,
      recoveryKey: body.recoveryKey,
      password: body.password,
      sealKey: key,
    });
    return json(200, withoutToken(result), event.request, result.token);
  }
  if (action === "logout") {
    await logoutAccount(dir, token);
    return json(200, { ok: true }, event.request, "");
  }
  if (action === "oauth-start") {
    const origin = new URL(event.request.url).origin;
    const result = await beginOAuth(dir, token, {
      providerId: body.provider,
      origin,
      env: process.env,
      sealKey: key,
    });
    return json(200, result, event.request);
  }
  return json(404, { error: "That action is not on this page." }, event.request);
}

export async function GET(event: APIEvent) {
  try {
    return await handle(event);
  } catch (err) {
    return fail(err, event.request);
  }
}

export async function POST(event: APIEvent) {
  try {
    return await handle(event);
  } catch (err) {
    return fail(err, event.request);
  }
}

function fail(err: unknown, request: Request) {
  const known = failure(err);
  if (known) return json(known.status, { error: known.message }, request);
  console.error("auth action failed");
  return json(500, { error: "The sign-in service could not finish that step. Try again." }, request);
}
