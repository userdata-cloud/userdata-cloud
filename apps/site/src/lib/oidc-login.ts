export type OidcProviderId = "google" | "microsoft" | "apple" | "firefox";

/**
 * Asks the server to start a known provider. The page changes location only when the server
 * returns an authorize URL. A missing client id or secret never produces that URL.
 */
export async function startLogin(providerId: OidcProviderId): Promise<string | null> {
  const res = await fetch("/api/auth/oauth-start", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ provider: providerId }),
  });
  let body: { url?: string; error?: string } = {};
  try {
    body = await res.json();
  } catch {
    body = {};
  }
  if (!res.ok || typeof body.url !== "string" || body.url.length === 0) {
    return body.error || "That provider is not available. This page did not open an issuer.";
  }
  window.location.assign(body.url);
  return null;
}
