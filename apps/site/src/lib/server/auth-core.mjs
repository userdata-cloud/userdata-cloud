import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { ADDRESS_HELP, PASSWORD_HELP, PASSWORD_MIN, normalizeAddress, validAddress } from "../account-rules.mjs";
import {
  OIDC_PROVIDERS,
  accountOauthRefusal,
  emailOnFile,
  findProvider,
  pageOauthNote,
  providerDecision,
  unknownProviderNote,
} from "../oidc-providers.mjs";

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const OAUTH_TTL_MS = 10 * 60 * 1000;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_ALPHABET = "abcdefghijkmnopqrstuvwxyz23456789";
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export class AuthError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

const chains = new Map();

function locked(dir, fn) {
  const prev = chains.get(dir) || Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  chains.set(
    dir,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

function emptyStore() {
  return { accounts: {}, sessions: {}, oauth: {} };
}

function storeFile(dir) {
  return path.join(dir, "accounts.json");
}

function loadStore(dir) {
  const file = storeFile(dir);
  if (!fs.existsSync(file)) return emptyStore();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      accounts: parsed.accounts && typeof parsed.accounts === "object" ? parsed.accounts : {},
      sessions: parsed.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
      oauth: parsed.oauth && typeof parsed.oauth === "object" ? parsed.oauth : {},
    };
  } catch {
    throw new AuthError("The account file could not be read. Nothing was changed.");
  }
}

function saveStore(dir, data) {
  fs.mkdirSync(dir, { recursive: true });
  const file = storeFile(dir);
  const tmp = path.join(dir, `accounts.${process.pid}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  try {
    if (fs.existsSync(file)) fs.rmSync(file);
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function decodeSealKey(text) {
  const raw = String(text ?? "").trim();
  const candidates = [Buffer.from(raw, "base64url"), Buffer.from(raw, "base64")];
  const key = candidates.find((buf) => buf.length === 32);
  if (!key) {
    throw new AuthError("ACCOUNT_SEAL_KEY must decode to 32 bytes. The authenticator secret was not stored.");
  }
  return key;
}

function sealPath(dir) {
  return path.join(dir, "seal.key");
}

function resolveSeal(dir, sealKey) {
  if (sealKey) return decodeSealKey(sealKey);
  if (process.env.ACCOUNT_SEAL_KEY) return decodeSealKey(process.env.ACCOUNT_SEAL_KEY);
  const file = sealPath(dir);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true });
    const created = randomBytes(32);
    fs.writeFileSync(file, `${created.toString("base64url")}\n`, { mode: 0o600 });
    return created;
  }
  return decodeSealKey(fs.readFileSync(file, "utf8"));
}

function seal(plain, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1$${iv.toString("base64url")}$${tag.toString("base64url")}$${enc.toString("base64url")}`;
}

function unseal(payload, key) {
  const [version, iv, tag, data] = String(payload ?? "").split("$");
  if (version !== "v1" || !iv || !tag || !data) {
    throw new AuthError("The authenticator secret could not be read. Sign in again and set it up if this account is new.");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

function hashSecret(value) {
  const salt = randomBytes(16);
  const hash = scryptSync(value, salt, 32, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

function verifySecret(value, stored) {
  try {
    const parts = String(stored ?? "").split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return false;
    const expect = Buffer.from(parts[5], "base64url");
    const got = scryptSync(value, Buffer.from(parts[4], "base64url"), expect.length, {
      N: Number(parts[1]),
      r: Number(parts[2]),
      p: Number(parts[3]),
      maxmem: 64 * 1024 * 1024,
    });
    if (got.length !== expect.length) return false;
    return timingSafeEqual(got, expect);
  } catch {
    return false;
  }
}

let dummyPasswordHash = "";
function dummyHash() {
  if (!dummyPasswordHash) dummyPasswordHash = hashSecret("not-a-real-password");
  return dummyPasswordHash;
}

function hashCode(code) {
  const salt = randomBytes(16).toString("base64url");
  const digest = createHash("sha256").update(`${salt}:${normalizeUserCode(code)}`).digest("base64url");
  return `sha256$${salt}$${digest}`;
}

function codeMatches(code, stored) {
  const parts = String(stored ?? "").split("$");
  if (parts.length !== 3 || parts[0] !== "sha256") return false;
  const got = createHash("sha256").update(`${parts[1]}:${normalizeUserCode(code)}`).digest("base64url");
  const left = Buffer.from(got);
  const right = Buffer.from(parts[2]);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function normalizeUserCode(value) {
  return String(value ?? "").trim().toLowerCase().replace(/[\s-]/g, "");
}

function randomGrouped(groups, size) {
  const count = groups * size;
  const bytes = randomBytes(count);
  let raw = "";
  for (let i = 0; i < count; i += 1) raw += KEY_ALPHABET[bytes[i] % KEY_ALPHABET.length];
  const parts = [];
  for (let i = 0; i < groups; i += 1) parts.push(raw.slice(i * size, (i + 1) * size));
  return parts.join("-");
}

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(text) {
  const clean = String(text ?? "").toUpperCase().replace(/=+$/g, "").replace(/\s/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const char of clean) {
    const idx = BASE32.indexOf(char);
    if (idx < 0) throw new AuthError("The authenticator setup key could not be read.");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function hotp(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", secret).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const bin = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(bin % 1_000_000).padStart(6, "0");
}

export function totpCode(secret, now = Date.now()) {
  const counter = Math.floor(now / 1000 / 30);
  return hotp(base32Decode(secret), counter);
}

function totpMatches(secret, code, now = Date.now()) {
  const digits = String(code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(digits)) return false;
  const counter = Math.floor(now / 1000 / 30);
  const key = base32Decode(secret);
  for (let skew = -1; skew <= 1; skew += 1) {
    const expect = hotp(key, counter + skew);
    const left = Buffer.from(expect);
    const right = Buffer.from(digits);
    if (left.length === right.length && timingSafeEqual(left, right)) return true;
  }
  return false;
}

export function otpauthUrl(address, secret) {
  const label = encodeURIComponent(`userdata.cloud:${address}`);
  const issuer = encodeURIComponent("userdata.cloud");
  return `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

function requirePassword(password) {
  if (String(password ?? "").length < PASSWORD_MIN) throw new AuthError(PASSWORD_HELP);
}

function requireAddress(address) {
  const normalized = normalizeAddress(address);
  if (!validAddress(normalized)) throw new AuthError(ADDRESS_HELP);
  return normalized;
}

function newToken() {
  return randomBytes(32).toString("base64url");
}

function prune(data) {
  const now = Date.now();
  for (const [key, row] of Object.entries(data.sessions)) {
    if (!row || row.exp < now) delete data.sessions[key];
  }
  for (const [key, row] of Object.entries(data.oauth)) {
    if (!row || row.exp < now) delete data.oauth[key];
  }
}

function liveSession(data, token) {
  if (!token) return null;
  const row = data.sessions[token];
  if (!row || row.exp < Date.now()) return null;
  return row;
}

function publicSession(account, session) {
  return {
    username: account.address,
    email: account.backupEmail || "",
    hasPassword: Boolean(account.passwordHash),
    createdAt: session.createdAt,
  };
}

function backupPlain(account, sealKey) {
  if (!account.backupCodesEnc) return [];
  const parsed = JSON.parse(unseal(account.backupCodesEnc, sealKey));
  return Array.isArray(parsed) ? parsed.map(String) : [];
}

function enrollPayload(account, sealKey) {
  const secret = unseal(account.totpEnc, sealKey);
  return {
    step: "enroll",
    address: account.address,
    totpSecret: secret,
    otpauthUrl: otpauthUrl(account.address, secret),
    backupCodes: backupPlain(account, sealKey),
  };
}

function issueSession(data, address, stage) {
  const token = newToken();
  data.sessions[token] = {
    address,
    stage,
    exp: Date.now() + SESSION_TTL_MS,
    createdAt: new Date().toISOString(),
  };
  return token;
}

function finishSignIn(account, session) {
  account.totpVerified = true;
  account.backupCodesEnc = "";
  session.stage = "full";
  session.createdAt = new Date().toISOString();
  session.exp = Date.now() + SESSION_TTL_MS;
  return publicSession(account, session);
}

function update(dir, sealKey, fn) {
  return locked(dir, async () => {
    const data = loadStore(dir);
    const key = resolveSeal(dir, sealKey);
    prune(data);
    const result = await fn(data, key);
    saveStore(dir, data);
    return result;
  });
}

function makeFactors(address, password, key) {
  const totpSecret = base32Encode(randomBytes(20));
  const backupCodes = [];
  while (backupCodes.length < 8) {
    const code = randomGrouped(2, 4);
    if (!backupCodes.includes(code)) backupCodes.push(code);
  }
  const recoveryKey = randomGrouped(5, 4);
  return {
    recoveryKey,
    totpSecret,
    backupCodes,
    record: {
      address,
      passwordHash: hashSecret(password),
      recoveryKeyHash: hashSecret(normalizeUserCode(recoveryKey)),
      backupEmail: "",
      totpEnc: seal(totpSecret, key),
      totpVerified: false,
      backupCodeHashes: backupCodes.map((code) => ({ hash: hashCode(code), used: false })),
      backupCodesEnc: seal(JSON.stringify(backupCodes), key),
      createdAt: new Date().toISOString(),
    },
  };
}

export function registerAccount(dir, input) {
  return update(dir, input.sealKey, (data, key) => {
    const address = requireAddress(input.address);
    requirePassword(input.password);
    if (data.accounts[address]) {
      throw new AuthError("That address already has an account. Sign in with the password.");
    }
    const made = makeFactors(address, input.password, key);
    data.accounts[address] = made.record;
    const token = issueSession(data, address, "enroll");
    return {
      token,
      step: "recovery",
      address,
      recoveryKey: made.recoveryKey,
      totpSecret: made.totpSecret,
      otpauthUrl: otpauthUrl(address, made.totpSecret),
      backupCodes: made.backupCodes,
    };
  });
}

const SIGN_IN_MISS = "That address and password do not match. Try again, or use the recovery key if you lost the password.";

export function signInAccount(dir, input) {
  return update(dir, input.sealKey, (data, key) => {
    const address = normalizeAddress(input.address);
    const account = validAddress(address) ? data.accounts[address] : null;
    const password = String(input.password ?? "");
    const passwordOk = account ? verifySecret(password, account.passwordHash) : false;
    if (!passwordOk) {
      if (!account) verifySecret(password, dummyHash());
      throw new AuthError(SIGN_IN_MISS, 401);
    }
    const token = issueSession(data, address, account.totpVerified ? "totp" : "enroll");
    if (!account.totpVerified) return { token, ...enrollPayload(account, key) };
    return { token, step: "totp", address };
  });
}

function requireFactorSession(data, token) {
  const session = liveSession(data, token);
  if (!session) {
    throw new AuthError("Sign in with your userdata address and password first.", 401);
  }
  const account = data.accounts[session.address];
  if (!account) throw new AuthError("Sign in with your userdata address and password first.", 401);
  return { session, account };
}

export function confirmTotp(dir, token, code, options = {}) {
  return update(dir, options.sealKey, (data, key) => {
    const { session, account } = requireFactorSession(data, token);
    if (session.stage === "full" && account.totpVerified) {
      return { token, session: publicSession(account, session) };
    }
    const digits = String(code ?? "").replace(/\s/g, "");
    if (!/^\d{6}$/.test(digits)) {
      throw new AuthError("An authenticator code is 6 digits. Use a backup code if you do not have the authenticator.", 401);
    }
    const secret = unseal(account.totpEnc, key);
    if (!totpMatches(secret, digits, options.now ?? Date.now())) {
      throw new AuthError("That code does not match. Wait for the next code in the authenticator, or use a backup code.", 401);
    }
    return { token, session: finishSignIn(account, session) };
  });
}

export function useBackupCode(dir, token, code, options = {}) {
  return update(dir, options.sealKey, (data) => {
    const { session, account } = requireFactorSession(data, token);
    let matched = false;
    for (const row of account.backupCodeHashes) {
      if (!codeMatches(code, row.hash)) continue;
      matched = true;
      if (row.used) {
        throw new AuthError("That backup code was already used. Use a different backup code, or a code from the authenticator.", 401);
      }
      row.used = true;
      break;
    }
    if (!matched) {
      throw new AuthError("That backup code does not match. Check the code and try again.", 401);
    }
    return { token, session: finishSignIn(account, session) };
  });
}

export function setBackupEmail(dir, token, email, options = {}) {
  return update(dir, options.sealKey, (data) => {
    const session = liveSession(data, token);
    const account = session?.stage === "full" ? data.accounts[session.address] : null;
    if (!account) {
      throw new AuthError("Sign in with your userdata address and password, then the authenticator code, before saving a backup email.", 401);
    }
    const value = String(email ?? "").trim();
    if (value) {
      if (!emailOnFile(value)) {
        throw new AuthError("A backup email looks like name@example.com. Leave it empty if you do not want one yet.");
      }
      if (value.toLowerCase() === account.address) {
        throw new AuthError("A backup email is a different mailbox you can still open. The userdata address is the sign-in name.");
      }
    }
    account.backupEmail = value;
    return { session: publicSession(account, session) };
  });
}

export function recoverAccount(dir, input) {
  return update(dir, input.sealKey, (data, key) => {
    const address = normalizeAddress(input.address);
    const account = validAddress(address) ? data.accounts[address] : null;
    const keyText = normalizeUserCode(input.recoveryKey);
    requirePassword(input.password);
    const matches = account ? verifySecret(keyText, account.recoveryKeyHash) : false;
    if (!matches) {
      if (!account) verifySecret(keyText, dummyHash());
      throw new AuthError("That address and recovery key do not match. Check both and try again.", 401);
    }
    account.passwordHash = hashSecret(String(input.password));
    for (const [token, row] of Object.entries(data.sessions)) {
      if (row?.address === address) delete data.sessions[token];
    }
    const token = issueSession(data, address, account.totpVerified ? "totp" : "enroll");
    if (!account.totpVerified) return { token, ...enrollPayload(account, key) };
    return { token, step: "totp", address };
  });
}

export function readAuthState(dir, token, options = {}) {
  return update(dir, options.sealKey, (data) => {
    const session = liveSession(data, token);
    if (!session) return { session: null };
    const account = data.accounts[session.address];
    if (!account) return { session: null };
    if (session.stage !== "full") return { session: null, step: session.stage, address: account.address };
    return { session: publicSession(account, session) };
  });
}

export function readEnrollment(dir, token, options = {}) {
  return update(dir, options.sealKey, (data, key) => {
    const session = liveSession(data, token);
    const account = session ? data.accounts[session.address] : null;
    if (!session || session.stage !== "enroll" || !account || account.totpVerified) {
      throw new AuthError("The authenticator is already set up, or sign-in has not reached that step.", 401);
    }
    return enrollPayload(account, key);
  });
}

export function logoutAccount(dir, token) {
  return update(dir, undefined, (data) => {
    if (token && data.sessions[token]) delete data.sessions[token];
    return { ok: true };
  });
}

export function providerStatus(dir, token, env, options = {}) {
  return update(dir, options.sealKey, (data) => {
    const session = liveSession(data, token);
    const account = session?.stage === "full" ? data.accounts[session.address] : null;
    const hasPassword = Boolean(account?.passwordHash);
    const backupEmail = account?.backupEmail || "";
    const source = env || {};
    return {
      note: pageOauthNote(hasPassword, backupEmail),
      providers: OIDC_PROVIDERS.map((provider) => {
        const decision = providerDecision({
          hasPassword,
          backupEmail,
          clientId: source[provider.clientIdEnv],
          clientSecret: source[provider.clientSecretEnv],
          label: provider.label,
          clientIdEnv: provider.clientIdEnv,
          clientSecretEnv: provider.clientSecretEnv,
        });
        return { id: provider.id, label: provider.label, enabled: decision.allowed, reason: decision.reason };
      }),
      unknown: {
        enabled: hasPassword && emailOnFile(backupEmail),
        reason: hasPassword && emailOnFile(backupEmail) ? unknownProviderNote : accountOauthRefusal(hasPassword),
      },
    };
  });
}

export function beginOAuth(dir, token, input) {
  return update(dir, input.sealKey, (data) => {
    const provider = findProvider(input.providerId);
    if (!provider) throw new AuthError(unknownProviderNote);
    const session = liveSession(data, token);
    const account = session?.stage === "full" ? data.accounts[session.address] : null;
    const source = input.env || {};
    const clientId = String(source[provider.clientIdEnv] ?? "").trim();
    const clientSecret = String(source[provider.clientSecretEnv] ?? "").trim();
    const decision = providerDecision({
      hasPassword: Boolean(account?.passwordHash),
      backupEmail: account?.backupEmail || "",
      clientId,
      clientSecret,
      label: provider.label,
      clientIdEnv: provider.clientIdEnv,
      clientSecretEnv: provider.clientSecretEnv,
    });
    if (!decision.allowed) throw new AuthError(decision.reason);
    const origin = String(input.origin ?? "").replace(/\/$/, "");
    if (!/^https?:\/\//.test(origin)) {
      throw new AuthError("This page could not tell which site to return to. The provider was not opened.");
    }
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(16).toString("base64url");
    const nonce = randomBytes(16).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    data.oauth[state] = { verifier, nonce, providerId: provider.id, exp: Date.now() + OAUTH_TTL_MS };
    const url = new URL(provider.authorizationEndpoint);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("response_mode", "query");
    url.searchParams.set("scope", "openid");
    url.searchParams.set("redirect_uri", `${origin}/login`);
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    const href = url.toString();
    if (clientSecret && href.includes(clientSecret)) {
      throw new AuthError(`${provider.label} was not opened. The client secret must stay on the server.`);
    }
    return { url: href };
  });
}
