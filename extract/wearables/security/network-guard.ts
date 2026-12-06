import { PROVIDERS } from "../providers";
import { LINKUP_HOSTS } from "../../libre/linkup-hosts";

// Wearable code may only talk to the providers' own API and token hosts
// (and LibreLinkUp's, which has no OAuth provider entry).
const ALLOWED_HOSTS = new Set([
  ...Object.values(PROVIDERS).flatMap((p) => p.hosts ?? [new URL(p.apiBase).hostname, new URL(p.tokenUrl).hostname]),
  ...LINKUP_HOSTS
]);

export function assertAllowedOutgoingUrl(url: string): void {
  const host = new URL(url).hostname;
  if (!ALLOWED_HOSTS.has(host)) {
    throw new Error(`Blocked outgoing wearables request to ${host}. Allowed hosts: ${[...ALLOWED_HOSTS].join(", ")}`);
  }
}

export async function guardedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  assertAllowedOutgoingUrl(url);
  return fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(60000) });
}
