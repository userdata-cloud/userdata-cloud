/** Known issuers. There is no mapping for any other provider, including GitHub. */

export const OIDC_PROVIDERS = [
  {
    id: "google",
    label: "Google",
    issuer: "https://accounts.google.com",
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    clientIdEnv: "VITE_OIDC_GOOGLE_CLIENT_ID",
    clientSecretEnv: "OIDC_GOOGLE_CLIENT_SECRET",
  },
  {
    id: "microsoft",
    label: "Microsoft",
    issuer: "https://login.microsoftonline.com/common/v2.0",
    authorizationEndpoint: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    clientIdEnv: "VITE_OIDC_MICROSOFT_CLIENT_ID",
    clientSecretEnv: "OIDC_MICROSOFT_CLIENT_SECRET",
  },
  {
    id: "apple",
    label: "Apple",
    issuer: "https://appleid.apple.com",
    authorizationEndpoint: "https://appleid.apple.com/auth/authorize",
    clientIdEnv: "VITE_OIDC_APPLE_CLIENT_ID",
    clientSecretEnv: "OIDC_APPLE_CLIENT_SECRET",
  },
  {
    id: "firefox",
    label: "Firefox",
    issuer: "https://accounts.firefox.com",
    authorizationEndpoint: "https://accounts.firefox.com/authorization",
    clientIdEnv: "VITE_OIDC_FIREFOX_CLIENT_ID",
    clientSecretEnv: "OIDC_FIREFOX_CLIENT_SECRET",
  },
];

export const unknownProviderNote =
  "This site has no mapping for an unknown provider, so this does not open an issuer.";

export const oauthReadyNote =
  "A provider is an extra way in. It opens only when that provider's client id and secret are set on the server. This page does not open a provider that is missing those.";

export function emailOnFile(email) {
  const value = String(email ?? "").trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function accountOauthRefusal(hasPassword) {
  if (!hasPassword) {
    return "Sign in with your userdata address and password first. A userdata address looks like name@mail.userdata.cloud. Google, Microsoft, Apple, and Firefox stay off until that account has a password and a backup email. A backup email is another mailbox you can still open. Add it in Settings. A provider does not create the account.";
  }
  return "Google, Microsoft, Apple, and Firefox stay off until this account has a backup email. A backup email is another mailbox you can still open. Add it in Settings. The password is already on the account. A provider does not create the account.";
}

export function pageOauthNote(hasPassword, backupEmail) {
  if (!hasPassword || !emailOnFile(backupEmail)) return accountOauthRefusal(Boolean(hasPassword));
  return oauthReadyNote;
}

/**
 * OAuth is allowed only when the account has a password, a backup email, and both client env values.
 * A missing value refuses. The reason names the env vars and does not include their values.
 */
export function providerDecision(input) {
  const hasPassword = input.hasPassword === true;
  const backupEmail = input.backupEmail ?? "";
  if (!hasPassword || !emailOnFile(backupEmail)) {
    return { allowed: false, reason: accountOauthRefusal(hasPassword) };
  }
  const missing = [];
  if (!String(input.clientId ?? "").trim()) missing.push(input.clientIdEnv);
  if (!String(input.clientSecret ?? "").trim()) missing.push(input.clientSecretEnv);
  if (missing.length) {
    const listed = missing.length === 2 ? `${missing[0]} and ${missing[1]}` : missing[0];
    const verb = missing.length === 2 ? "are" : "is";
    return {
      allowed: false,
      reason: `${input.label} stays off until ${listed} ${verb} set on the server. This page will not open ${input.label}.`,
    };
  }
  return { allowed: true, reason: "" };
}

export function findProvider(id) {
  return OIDC_PROVIDERS.find((provider) => provider.id === id);
}
