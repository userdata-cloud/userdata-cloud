import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { randomBytes } from "node:crypto";

import { providerDecision } from "../oidc-providers.mjs";
import {
  AuthError,
  beginOAuth,
  confirmTotp,
  registerAccount,
  recoverAccount,
  setBackupEmail,
  signInAccount,
  totpCode,
  useBackupCode,
} from "./auth-core.mjs";

const GOOGLE = {
  label: "Google",
  clientIdEnv: "VITE_OIDC_GOOGLE_CLIENT_ID",
  clientSecretEnv: "OIDC_GOOGLE_CLIENT_SECRET",
};

const FULL_ENV = {
  VITE_OIDC_GOOGLE_CLIENT_ID: "test-client",
  OIDC_GOOGLE_CLIENT_SECRET: "test-secret",
};

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prv-auth-"));
  const sealKey = randomBytes(32).toString("base64url");
  return { dir, sealKey };
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

test("authenticator codes match the published SHA1 test vector", () => {
  assert.equal(totpCode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59_000), "287082");
});

test("oauth is refused without a password", () => {
  const decision = providerDecision({
    hasPassword: false,
    backupEmail: "person@example.com",
    clientId: "test-client",
    clientSecret: "test-secret",
    ...GOOGLE,
  });
  assert.equal(decision.allowed, false);
  assert.match(decision.reason, /password/i);
});

test("oauth is refused with a password and no backup email", () => {
  const decision = providerDecision({
    hasPassword: true,
    backupEmail: "",
    clientId: "test-client",
    clientSecret: "test-secret",
    ...GOOGLE,
  });
  assert.equal(decision.allowed, false);
  assert.match(decision.reason, /backup email/i);
});

test("oauth is refused when the client id or secret is unset", () => {
  const missingSecret = providerDecision({
    hasPassword: true,
    backupEmail: "person@example.com",
    clientId: "test-client",
    clientSecret: "",
    ...GOOGLE,
  });
  assert.equal(missingSecret.allowed, false);
  assert.match(missingSecret.reason, /OIDC_GOOGLE_CLIENT_SECRET/);
  assert.match(missingSecret.reason, /will not open Google/);

  const missingBoth = providerDecision({
    hasPassword: true,
    backupEmail: "person@example.com",
    clientId: "",
    clientSecret: "",
    ...GOOGLE,
  });
  assert.equal(missingBoth.allowed, false);
  assert.match(missingBoth.reason, /VITE_OIDC_GOOGLE_CLIENT_ID/);
  assert.match(missingBoth.reason, /OIDC_GOOGLE_CLIENT_SECRET/);
});

test("oauth is allowed only when the password, backup email, and client env are set", () => {
  const decision = providerDecision({
    hasPassword: true,
    backupEmail: "person@example.com",
    clientId: "test-client",
    clientSecret: "test-secret",
    ...GOOGLE,
  });
  assert.equal(decision.allowed, true);
  assert.equal(decision.reason, "");
});

test("beginOAuth does not return an issuer URL unless the gate and env pass", async () => {
  const { dir, sealKey } = scratch();
  try {
    const created = await registerAccount(dir, {
      address: "ada@mail.userdata.cloud",
      password: "pw-marker-9f3a-long",
      sealKey,
    });
    const signedIn = await confirmTotp(dir, created.token, totpCode(created.totpSecret), { sealKey });
    assert.equal(signedIn.session.hasPassword, true);
    assert.equal(signedIn.session.email, "");

    await assert.rejects(
      () => beginOAuth(dir, "", { providerId: "google", origin: "http://localhost:3000", env: FULL_ENV, sealKey }),
      (err) => err instanceof AuthError && /password/i.test(err.message),
    );
    await assert.rejects(
      () =>
        beginOAuth(dir, created.token, {
          providerId: "google",
          origin: "http://localhost:3000",
          env: FULL_ENV,
          sealKey,
        }),
      (err) => err instanceof AuthError && /backup email/i.test(err.message),
    );

    await setBackupEmail(dir, created.token, "ada.backup@example.com", { sealKey });

    await assert.rejects(
      () => beginOAuth(dir, created.token, { providerId: "google", origin: "http://localhost:3000", env: {}, sealKey }),
      (err) => err instanceof AuthError && /OIDC_GOOGLE_CLIENT_SECRET/.test(err.message) && !("url" in err),
    );

    const started = await beginOAuth(dir, created.token, {
      providerId: "google",
      origin: "http://localhost:3000",
      env: FULL_ENV,
      sealKey,
    });
    assert.match(started.url, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
    assert.match(started.url, /client_id=test-client/);
    assert.equal(started.url.includes("test-secret"), false);
    assert.equal(started.url.includes("client_secret"), false);

    await assert.rejects(
      () =>
        beginOAuth(dir, created.token, {
          providerId: "github",
          origin: "http://localhost:3000",
          env: FULL_ENV,
          sealKey,
        }),
      (err) => err instanceof AuthError && /does not open an issuer/.test(err.message) && !String(err.message).includes("github.com"),
    );
  } finally {
    cleanup(dir);
  }
});

test("a backup code works once", async () => {
  const { dir, sealKey } = scratch();
  try {
    const created = await registerAccount(dir, {
      address: "bea@mail.userdata.cloud",
      password: "pw-marker-9f3a-long",
      sealKey,
    });
    const code = created.backupCodes[0];
    const first = await useBackupCode(dir, created.token, code, { sealKey });
    assert.equal(first.session.hasPassword, true);
    await assert.rejects(
      () => useBackupCode(dir, created.token, code, { sealKey }),
      (err) => err instanceof AuthError && /already used/.test(err.message),
    );
    const raw = fs.readFileSync(path.join(dir, "accounts.json"), "utf8");
    const stored = JSON.parse(raw);
    const used = stored.accounts["bea@mail.userdata.cloud"].backupCodeHashes.filter((row) => row.used);
    assert.equal(used.length, 1);
  } finally {
    cleanup(dir);
  }
});

test("the recovery key, password, authenticator secret, and backup codes are not stored as plaintext", async () => {
  const { dir, sealKey } = scratch();
  try {
    const created = await registerAccount(dir, {
      address: "cy@mail.userdata.cloud",
      password: "pw-marker-9f3a-long",
      sealKey,
    });
    const file = path.join(dir, "accounts.json");
    const before = fs.readFileSync(file, "utf8");
    assert.equal(before.includes(created.recoveryKey), false);
    assert.equal(before.includes("pw-marker-9f3a-long"), false);
    assert.equal(before.includes(created.totpSecret), false);
    for (const code of created.backupCodes) assert.equal(before.includes(code), false);

    const signedIn = await signInAccount(dir, {
      address: "cy@mail.userdata.cloud",
      password: "pw-marker-9f3a-long",
      sealKey,
    });
    assert.equal(signedIn.step, "enroll");

    const recovered = await recoverAccount(dir, {
      address: "cy@mail.userdata.cloud",
      recoveryKey: created.recoveryKey,
      password: "new-password-marker-22",
      sealKey,
    });
    assert.equal(recovered.step, "enroll");
    await assert.rejects(
      () =>
        signInAccount(dir, {
          address: "cy@mail.userdata.cloud",
          password: "pw-marker-9f3a-long",
          sealKey,
        }),
      (err) => err instanceof AuthError,
    );
    const next = await signInAccount(dir, {
      address: "cy@mail.userdata.cloud",
      password: "new-password-marker-22",
      sealKey,
    });
    assert.equal(next.step, "enroll");

    const after = fs.readFileSync(file, "utf8");
    assert.equal(after.includes(created.recoveryKey), false);
    assert.equal(after.includes("pw-marker-9f3a-long"), false);
    assert.equal(after.includes("new-password-marker-22"), false);
    assert.equal(after.includes(created.totpSecret), false);
  } finally {
    cleanup(dir);
  }
});
