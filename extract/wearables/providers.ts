import { getSecret, setSecret } from "../../shared/keychain";

// The wearables AyuOS talks to directly. Client IDs/secrets are entered on the
// app's setup page (/setup/wearables) and kept in the Keychain; .env values
// still work as a fallback for older installs. The redirect URIs are the
// ones already registered in each provider's developer console, which is why
// AyuOS answers them on localhost:8000 (see app/wearable-callback.ts).

export type WearableProvider = "oura" | "whoop" | "dexcom";

export const WEARABLE_PROVIDERS: readonly WearableProvider[] = ["oura", "whoop", "dexcom"];

export interface ProviderInfo {
  id: WearableProvider;
  name: string;
  authorizeUrl: string;
  tokenUrl: string;
  apiBase: string;
  scope: string;
  // Whoop rejects refresh requests that don't restate a scope.
  refreshScope?: string;
  // Every host the provider may be reached on, when that depends on a
  // setting (Dexcom's region); the network guard allows all of them.
  hosts?: string[];
}

// Dexcom serves each region from its own host (developer.dexcom.com,
// "Endpoint Overview"). A login belongs to the region it was made in.
export const DEXCOM_REGIONS = {
  us: { label: "United States", base: "https://api.dexcom.com" },
  eu: { label: "Outside the US (Europe, India and elsewhere)", base: "https://api.dexcom.eu" },
  jp: { label: "Japan", base: "https://api.dexcom.jp" },
  sandbox: { label: "Sandbox (Dexcom's simulated test users)", base: "https://sandbox-api.dexcom.com" }
} as const;
export type DexcomRegion = keyof typeof DEXCOM_REGIONS;

export function isDexcomRegion(value: string): value is DexcomRegion {
  return Object.hasOwn(DEXCOM_REGIONS, value);
}

export function dexcomRegion(): DexcomRegion {
  const value = (getSecret("dexcom-region") ?? process.env.DEXCOM_REGION ?? "").trim();
  return isDexcomRegion(value) ? value : "us";
}

export function saveDexcomRegion(region: DexcomRegion): void {
  setSecret("dexcom-region", region);
}

const dexcomBase = () => DEXCOM_REGIONS[dexcomRegion()].base;

export const PROVIDERS: Record<WearableProvider, ProviderInfo> = {
  oura: {
    id: "oura",
    name: "Oura",
    authorizeUrl: "https://cloud.ouraring.com/oauth/authorize",
    tokenUrl: "https://api.ouraring.com/oauth/token",
    apiBase: "https://api.ouraring.com",
    // "stress" (daily_resilience) and "ring_configuration" aren't in Oura's
    // published scope list but are enforced: without them those endpoints 401.
    scope: "email personal daily activity heartrate workout tag session spo2 stress ring_configuration heart_health"
  },
  whoop: {
    id: "whoop",
    name: "Whoop",
    authorizeUrl: "https://api.prod.whoop.com/oauth/oauth2/auth",
    tokenUrl: "https://api.prod.whoop.com/oauth/oauth2/token",
    apiBase: "https://api.prod.whoop.com/developer",
    scope: "offline read:cycles read:sleep read:recovery read:workout read:body_measurement read:profile",
    refreshScope: "offline"
  },
  dexcom: {
    id: "dexcom",
    name: "Dexcom",
    // Region-dependent, so read at call time.
    get authorizeUrl() {
      return `${dexcomBase()}/v3/oauth2/login`;
    },
    get tokenUrl() {
      return `${dexcomBase()}/v3/oauth2/token`;
    },
    get apiBase() {
      return dexcomBase();
    },
    // The only scope Dexcom accepts; it grants all four data scopes.
    scope: "offline_access",
    hosts: Object.values(DEXCOM_REGIONS).map((r) => new URL(r.base).hostname)
  }
};

export const CALLBACK_PORT = 8000;

export function redirectUriFor(provider: WearableProvider): string {
  return `http://localhost:${CALLBACK_PORT}/api/v1/oauth/${provider}/callback`;
}

export function isWearableProvider(value: string): value is WearableProvider {
  return (WEARABLE_PROVIDERS as readonly string[]).includes(value);
}

export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

const PLACEHOLDER = /^(|public-client-id|private-secret-id|your-.*)$/;

// Keychain first (what the setup page saves), then .env.
export function credentialsFor(provider: WearableProvider): ClientCredentials | null {
  const clientId = getSecret(`${provider}-client-id`) ?? "";
  const clientSecret = getSecret(`${provider}-client-secret`) ?? "";
  if (clientId && clientSecret) return { clientId, clientSecret };

  const prefix = provider.toUpperCase();
  const envId = process.env[`${prefix}_CLIENT_ID`]?.trim() ?? "";
  const envSecret = process.env[`${prefix}_CLIENT_SECRET`]?.trim() ?? "";
  if (PLACEHOLDER.test(envId) || PLACEHOLDER.test(envSecret)) return null;
  return { clientId: envId, clientSecret: envSecret };
}

export function saveCredentials(provider: WearableProvider, credentials: ClientCredentials): void {
  setSecret(`${provider}-client-id`, credentials.clientId.trim());
  setSecret(`${provider}-client-secret`, credentials.clientSecret.trim());
}

// Single local user: readings are keyed by this id. Existing installs keep
// the id their history was stored under.
export function localUserId(): string {
  return process.env.AYUOS_USER_ID?.trim() || process.env.OPEN_WEARABLES_USER_ID?.trim() || "me";
}
