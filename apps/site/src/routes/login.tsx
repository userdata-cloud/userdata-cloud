import { Title } from "@solidjs/meta";
import { useNavigate } from "@solidjs/router";
import { Button } from "@kobalte/core/button";
import { createSignal, For, onMount, Show } from "solid-js";

import OAuthProviders from "~/components/OAuthProviders";
import { ADDRESS_HELP, PASSWORD_HELP, PASSWORD_MIN, validAddress } from "~/lib/account-rules.mjs";
import { authGet, authPost, type PublicSession } from "~/lib/auth-client";
import { writeSession } from "~/lib/session";

type Credentials = { kind: "credentials" };
type Recovery = {
  kind: "recovery";
  address: string;
  recoveryKey: string;
  totpSecret: string;
  otpauthUrl: string;
  backupCodes: string[];
};
type Enroll = {
  kind: "enroll";
  address: string;
  totpSecret: string;
  otpauthUrl: string;
  backupCodes: string[];
};
type Totp = { kind: "totp"; address: string };
type SignedIn = { kind: "signed-in"; address: string };
type Step = Credentials | Recovery | Enroll | Totp | SignedIn;

function remember(session: PublicSession | null | undefined) {
  if (!session?.username || session.hasPassword !== true) return;
  writeSession({
    username: session.username,
    email: session.email || "",
    hasPassword: true,
    createdAt: session.createdAt,
  });
}

export default function Login() {
  const navigate = useNavigate();
  const [mode, setMode] = createSignal<"signin" | "create">("signin");
  const [step, setStep] = createSignal<Step>({ kind: "credentials" });
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [backup, setBackup] = createSignal(false);
  const [copied, setCopied] = createSignal(false);

  onMount(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("code") || url.searchParams.has("state") || url.searchParams.has("error")) {
      setNotice(
        "The provider sent you back to this page. Sign-in still uses your userdata address and password. This page does not treat that return as a finished sign-in.",
      );
      url.searchParams.delete("code");
      url.searchParams.delete("state");
      url.searchParams.delete("error");
      const search = url.searchParams.toString();
      window.history.replaceState({}, "", search ? `${url.pathname}?${search}` : url.pathname);
    }
    void resume();
  });

  const resume = async () => {
    const result = await authGet("session");
    if (result.data.session?.username && result.data.session.hasPassword === true) {
      remember(result.data.session);
      setStep({ kind: "signed-in", address: result.data.session.username });
      return;
    }
    if (result.data.step === "totp" && result.data.address) {
      setStep({ kind: "totp", address: result.data.address });
      return;
    }
    if (result.data.step === "enroll") {
      const enroll = await authGet("enrollment");
      if (enroll.ok && enroll.data.address && enroll.data.totpSecret) {
        setStep({
          kind: "enroll",
          address: enroll.data.address,
          totpSecret: enroll.data.totpSecret,
          otpauthUrl: enroll.data.otpauthUrl || "",
          backupCodes: enroll.data.backupCodes || [],
        });
      }
    }
  };

  const copy = async (value: string) => {
    setCopied(false);
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setError("Select the key and copy it. This browser did not allow the page to copy it.");
    }
  };

  const onCredentials = async (ev: SubmitEvent) => {
    ev.preventDefault();
    setError(null);
    const form = ev.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const address = String(data.get("username") || "").trim();
    const password = String(data.get("password") || "");
    if (!validAddress(address)) {
      setError(ADDRESS_HELP);
      return;
    }
    if (password.length < PASSWORD_MIN) {
      setError(PASSWORD_HELP);
      return;
    }
    if (mode() === "create" && password !== String(data.get("confirm") || "")) {
      setError("Those passwords do not match. Enter the same password in both fields.");
      return;
    }
    setBusy(true);
    const result = await authPost(mode() === "create" ? "register" : "login", { address, password });
    setBusy(false);
    if (!result.ok) {
      setError(result.data.error || "The sign-in service could not finish that step. Try again.");
      return;
    }
    if (result.data.step === "recovery" && result.data.recoveryKey && result.data.totpSecret && result.data.address) {
      setStep({
        kind: "recovery",
        address: result.data.address,
        recoveryKey: result.data.recoveryKey,
        totpSecret: result.data.totpSecret,
        otpauthUrl: result.data.otpauthUrl || "",
        backupCodes: result.data.backupCodes || [],
      });
      return;
    }
    if (result.data.step === "enroll" && result.data.totpSecret && result.data.address) {
      setStep({
        kind: "enroll",
        address: result.data.address,
        totpSecret: result.data.totpSecret,
        otpauthUrl: result.data.otpauthUrl || "",
        backupCodes: result.data.backupCodes || [],
      });
      return;
    }
    setStep({ kind: "totp", address: result.data.address || address });
  };

  const onFactor = async (ev: SubmitEvent) => {
    ev.preventDefault();
    setError(null);
    const form = ev.currentTarget as HTMLFormElement;
    const code = String(new FormData(form).get("code") || "").trim();
    if (!code) {
      setError(backup() ? "Enter a backup code." : "Enter the 6-digit code from the authenticator.");
      return;
    }
    setBusy(true);
    const result = await authPost(backup() ? "backup-code" : "totp", { code });
    setBusy(false);
    if (!result.ok || !result.data.session) {
      setError(result.data.error || "That code does not match.");
      return;
    }
    remember(result.data.session);
    navigate("/app", { replace: true });
  };

  const onRecover = async (ev: SubmitEvent) => {
    ev.preventDefault();
    setError(null);
    const data = new FormData(ev.currentTarget as HTMLFormElement);
    const address = String(data.get("username") || "").trim();
    const recoveryKey = String(data.get("recoveryKey") || "").trim();
    const password = String(data.get("password") || "");
    if (!validAddress(address)) {
      setError(ADDRESS_HELP);
      return;
    }
    if (!recoveryKey) {
      setError("Enter the recovery key you saved when the account was created.");
      return;
    }
    if (password.length < PASSWORD_MIN) {
      setError(PASSWORD_HELP);
      return;
    }
    if (password !== String(data.get("confirm") || "")) {
      setError("Those passwords do not match. Enter the same password in both fields.");
      return;
    }
    setBusy(true);
    const result = await authPost("recovery", { address, recoveryKey, password });
    setBusy(false);
    if (!result.ok) {
      setError(result.data.error || "That address and recovery key do not match.");
      return;
    }
    if (result.data.step === "enroll" && result.data.totpSecret && result.data.address) {
      setStep({
        kind: "enroll",
        address: result.data.address,
        totpSecret: result.data.totpSecret,
        otpauthUrl: result.data.otpauthUrl || "",
        backupCodes: result.data.backupCodes || [],
      });
      return;
    }
    setStep({ kind: "totp", address: result.data.address || address });
  };

  const factorFields = () => (
    <form class="form" onSubmit={onFactor}>
      <div class="form__field">
        <label class="label" for="code">
          {backup() ? "Backup code" : "Authenticator code"}
        </label>
        <input
          class="input"
          id="code"
          name="code"
          type="text"
          inputMode={backup() ? "text" : "numeric"}
          autocomplete="one-time-code"
          spellcheck={false}
        />
      </div>
      <label class="check">
        <input type="checkbox" checked={backup()} onChange={(e) => setBackup(e.currentTarget.checked)} />
        This is a backup code
      </label>
      <div class="form__actions">
        <Button class="btn--signin" type="submit" disabled={busy()}>
          {backup() ? "Use backup code" : "Check code"}
        </Button>
      </div>
    </form>
  );

  return (
    <section class="login">
      <Title>Sign in — userdata.cloud</Title>
      <h1>Sign in</h1>
      <p>
        This page signs you in to userdata.cloud. Your sign-in name is a userdata address, like name@mail.userdata.cloud.
      </p>
      <Show when={notice()}>
        <p class="login__error">{notice()}</p>
      </Show>

      <Show when={step().kind === "credentials"}>
        <p>Create an account with that address and a password, or sign in if you already have one.</p>
        <div class="form__actions">
          <button class={mode() === "signin" ? "btn--signin" : "btn"} type="button" onClick={() => setMode("signin")}>
            Sign in
          </button>
          <button class={mode() === "create" ? "btn--signin" : "btn"} type="button" onClick={() => setMode("create")}>
            Create account
          </button>
        </div>
        <form class="form" onSubmit={onCredentials}>
          <div class="form__field">
            <label class="label" for="username">
              Userdata address
            </label>
            <input
              class="input"
              id="username"
              name="username"
              type="text"
              autocomplete="username"
              spellcheck={false}
              placeholder="name@mail.userdata.cloud"
            />
          </div>
          <div class="form__field">
            <label class="label" for="password">
              Password
            </label>
            <input
              class="input"
              id="password"
              name="password"
              type="password"
              autocomplete={mode() === "create" ? "new-password" : "current-password"}
            />
            <Show when={mode() === "create"}>
              <p class="login__oauth-note">{PASSWORD_HELP}</p>
            </Show>
          </div>
          <Show when={mode() === "create"}>
            <div class="form__field">
              <label class="label" for="confirm">
                Password again
              </label>
              <input class="input" id="confirm" name="confirm" type="password" autocomplete="new-password" />
            </div>
          </Show>
          <div class="form__actions">
            <Button class="btn--signin" type="submit" disabled={busy()}>
              {mode() === "create" ? "Create account" : "Sign in"}
            </Button>
          </div>
        </form>
        <Show when={mode() === "signin"}>
          <details class="login__switch">
            <summary>I lost the password</summary>
            <p>
              A recovery key replaces a lost password. It is the key you saved when the account was created. You still
              enter an authenticator code, or a backup code, after the password is replaced.
            </p>
            <form class="form" onSubmit={onRecover}>
              <div class="form__field">
                <label class="label" for="recovery-address">
                  Userdata address
                </label>
                <input
                  class="input"
                  id="recovery-address"
                  name="username"
                  type="text"
                  autocomplete="username"
                  spellcheck={false}
                  placeholder="name@mail.userdata.cloud"
                />
              </div>
              <div class="form__field">
                <label class="label" for="recoveryKey">
                  Recovery key
                </label>
                <input class="input" id="recoveryKey" name="recoveryKey" type="text" spellcheck={false} autocomplete="off" />
              </div>
              <div class="form__field">
                <label class="label" for="new-password">
                  New password
                </label>
                <input class="input" id="new-password" name="password" type="password" autocomplete="new-password" />
              </div>
              <div class="form__field">
                <label class="label" for="new-password-again">
                  New password again
                </label>
                <input class="input" id="new-password-again" name="confirm" type="password" autocomplete="new-password" />
              </div>
              <div class="form__actions">
                <Button class="btn--signin" type="submit" disabled={busy()}>
                  Replace password
                </Button>
              </div>
            </form>
          </details>
        </Show>
      </Show>

      <Show when={step().kind === "recovery" ? (step() as Recovery) : null} keyed>
        {(row) => (
          <>
            <h2>Save the recovery key</h2>
            <p>
              This recovery key is shown once. Save it somewhere you can still open if you lose the password. The server
              stores only a hash, so this page cannot show the key again.
            </p>
            <p class="login__secret">{row.recoveryKey}</p>
            <div class="form__actions">
              <button class="btn" type="button" onClick={() => void copy(row.recoveryKey)}>
                Copy recovery key
              </button>
              <Show when={copied()}>
                <span class="save-note">Copied</span>
              </Show>
            </div>
            <div class="form__actions">
              <button
                class="btn--signin"
                type="button"
                onClick={() => {
                  setCopied(false);
                  setStep({
                    kind: "enroll",
                    address: row.address,
                    totpSecret: row.totpSecret,
                    otpauthUrl: row.otpauthUrl,
                    backupCodes: row.backupCodes,
                  });
                }}
              >
                I saved this key
              </button>
            </div>
          </>
        )}
      </Show>

      <Show when={step().kind === "enroll" ? (step() as Enroll) : null} keyed>
        {(row) => (
          <>
              <h2>Set up an authenticator</h2>
              <p>
                An authenticator is an app that shows a 6-digit code that changes every 30 seconds. Add this setup key
                for {row.address}, then enter the code the app shows. A backup code works once if you do not have the
                app.
              </p>
              <p class="login__secret">{row.totpSecret}</p>
              <p class="login__oauth-note">
                If the authenticator can take a link, use this one. Otherwise type the setup key.
              </p>
              <p class="login__secret">{row.otpauthUrl}</p>
              <h2>Backup codes</h2>
              <p>
                Each backup code works once. Save them now. They are not shown again after this account is signed in.
              </p>
              <ul class="login__codes">
                <For each={row.backupCodes}>{(code) => <li>{code}</li>}</For>
              </ul>
              {factorFields()}
          </>
        )}
      </Show>

      <Show when={step().kind === "totp"}>
        <h2>Authenticator code</h2>
        <p>
          Enter the 6-digit code from the authenticator for {(step() as Totp).address}. A backup code works once if you
          do not have the authenticator.
        </p>
        {factorFields()}
      </Show>

      <Show when={step().kind === "signed-in"}>
        <p>You are signed in as {(step() as SignedIn).address}.</p>
        <p>
          <a class="btn btn--primary" href="/app">
            Open your vault
          </a>
        </p>
      </Show>

      <Show when={error()}>
        <p class="login__error">{error()}</p>
      </Show>

      <h2 class="login__providers">Link a provider</h2>
      <OAuthProviders />
    </section>
  );
}
