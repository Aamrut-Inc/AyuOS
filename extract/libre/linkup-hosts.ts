// LibreLinkUp's hosts: a global one that logs in and redirects each account
// to its region's host. Kept apart from linkup.ts so the wearables network
// guard can import it without an import cycle.
export const LINKUP_GLOBAL_HOST = "api.libreview.io";

export const LINKUP_REGIONS = ["ae", "ap", "au", "ca", "cn", "de", "eu", "eu2", "fr", "jp", "la", "ru", "us"] as const;
export type LinkUpRegion = (typeof LINKUP_REGIONS)[number];

export function isLinkUpRegion(value: unknown): value is LinkUpRegion {
  return typeof value === "string" && (LINKUP_REGIONS as readonly string[]).includes(value);
}

export function linkUpHost(region: LinkUpRegion | null): string {
  return region ? `api-${region}.libreview.io` : LINKUP_GLOBAL_HOST;
}

export const LINKUP_HOSTS = [LINKUP_GLOBAL_HOST, ...LINKUP_REGIONS.map(linkUpHost)];
