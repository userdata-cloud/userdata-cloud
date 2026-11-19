import { createSignal, For, onCleanup, onMount, Show } from "solid-js";

import { authGet, type ProviderButton } from "~/lib/auth-client";
import { startLogin, type OidcProviderId } from "~/lib/oidc-login";
import { accountOauthRefusal, OIDC_PROVIDERS } from "~/lib/oidc-providers.mjs";
import { subscribeSession } from "~/lib/session";

const KNOWN: OidcProviderId[] = ["google", "microsoft", "apple", "firefox"];

function initialProviders(): ProviderButton[] {
  const reason = accountOauthRefusal(false);
  return OIDC_PROVIDERS.map((provider: { id: string; label: string }) => ({
    id: provider.id,
    label: provider.label,
    enabled: false,
    reason,
  }));
}

export default function OAuthProviders() {
  const signedOut = accountOauthRefusal(false);
  const [note, setNote] = createSignal(signedOut);
  const [providers, setProviders] = createSignal<ProviderButton[]>(initialProviders());
  const [unknown, setUnknown] = createSignal({ enabled: false, reason: signedOut });
  const [error, setError] = createSignal<string | null>(null);

  const load = async () => {
    const result = await authGet("providers");
    if (!result.ok || !result.data.providers) {
      setError("The provider list could not be loaded. The buttons stay off, and this page did not open an issuer.");
      return;
    }
    setNote(result.data.note || signedOut);
    setProviders(result.data.providers);
    if (result.data.unknown) setUnknown(result.data.unknown);
  };

  onMount(() => {
    void load();
    const off = subscribeSession(() => {
      void load();
    });
    onCleanup(off);
  });

  const onProvider = async (id: string) => {
    setError(null);
    if (!KNOWN.includes(id as OidcProviderId)) {
      setError(unknown().reason);
      return;
    }
    const message = await startLogin(id as OidcProviderId);
    if (message) setError(message);
  };

  const onUnknown = () => {
    setError(unknown().reason);
  };

  return (
    <>
      <p class="login__oauth-note" id="oauth-note">
        {note()}
      </p>
      <div class="oauth-grid">
        <For each={providers()}>
          {(provider) => (
            <button
              class="btn--signin"
              type="button"
              id={`oauth-${provider.id}`}
              disabled={!provider.enabled}
              title={provider.reason || undefined}
              aria-describedby="oauth-note"
              onClick={() => void onProvider(provider.id)}
            >
              {provider.label}
            </button>
          )}
        </For>
        <button
          class="btn--signin"
          type="button"
          id="oauth-unknown"
          disabled={!unknown().enabled}
          title={unknown().reason}
          aria-describedby="oauth-note"
          onClick={onUnknown}
        >
          Another provider
        </button>
      </div>
      <Show when={error()}>
        <p class="login__error">{error()}</p>
      </Show>
    </>
  );
}
