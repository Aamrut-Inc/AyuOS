import { createHash } from "node:crypto";
import { guardedFetch } from "../wearables/security/network-guard";
import { ReconnectRequiredError } from "../wearables/oauth";
import { isLinkUpRegion, linkUpHost, type LinkUpRegion } from "./linkup-hosts";

// LibreLinkUp → AyuOS. LibreLinkUp is Abbott's app for people who follow a
// Libre user's glucose (family, carers). Its API is not public or documented;
// what's here is what the LibreLinkUp Android app sends, as used by the
// open-source Nightscout LibreLink Up uploader. Abbott can change it without
// notice, so failures are reported plainly and the CSV import stays.
//
// The person shares their Libre with a LibreLinkUp account (LibreLink app →
// Share → Connected Apps → LibreLinkUp) and AyuOS logs in as that follower.
//
// - Login returns an auth ticket valid for months. Every later response
//   carries a renewed ticket, which is saved, so regular syncs never expire.
//   The password itself is never stored.
// - Since app version 4.12 every data request must also send `account-id`:
//   the SHA-256 of the follower's user id.
// - A login may be redirected to the account's regional host.
// - /graph returns the last 12 hours of sensor readings (every 15 min on
//   Libre 2, 5 on Libre 3) plus the latest minute-by-minute value;
//   /logbook returns about two weeks of scans and alarm readings. Older data
//   isn't reachable: if AyuOS doesn't sync for over 12 hours, that stretch is
//   missing until a LibreView CSV is uploaded.
// - FactoryTimestamp is UTC, Timestamp is the phone's local time, both as
//   "M/D/YYYY h:mm:ss AM". Readings are stored to the minute, like the
//   LibreView CSV, so a reading that arrives both ways is stored once.

const APP_HEADERS = {
  "content-type": "application/json",
  accept: "application/json",
  "cache-control": "no-cache",
  product: "llu.android",
  // Abbott refuses apps older than a minimum version; raise this if logins
  // start failing with a "minimum version" error.
  version: "4.16.0"
};

export class LinkUpError extends Error {}

export interface LinkUpSession {
  token: string;
  expiresAt: Date | null;
  accountId: string;
  region: LinkUpRegion | null;
}

export interface LinkUpPatient {
  patientId: string;
  name: string;
}

interface Envelope<T> {
  status?: number;
  data?: T;
  error?: { message?: string };
  ticket?: { token?: string; expires?: number };
}

const url = (region: LinkUpRegion | null, path: string) => `https://${linkUpHost(region)}${path}`;

function ticketExpiry(expires: unknown): Date | null {
  return typeof expires === "number" && expires > 0 ? new Date(expires * 1000) : null;
}

async function readJson<T>(response: Response, what: string): Promise<Envelope<T>> {
  const text = await response.text();
  if (response.status === 429 || response.status === 430) {
    throw new LinkUpError(`LibreLinkUp is limiting requests (${what}); try again in a few minutes.`);
  }
  try {
    return JSON.parse(text) as Envelope<T>;
  } catch {
    throw new LinkUpError(`LibreLinkUp ${what} failed (${response.status}): ${text.slice(0, 200)}`);
  }
}

export async function linkUpLogin(email: string, password: string): Promise<LinkUpSession> {
  let region: LinkUpRegion | null = null;
  // At most one redirect: global host → regional host.
  for (let hop = 0; hop < 2; hop++) {
    const response = await guardedFetch(url(region, "/llu/auth/login"), {
      method: "POST",
      headers: APP_HEADERS,
      body: JSON.stringify({ email, password })
    });
    const body = await readJson<any>(response, "login");
    const data = body.data ?? {};

    if (data.redirect) {
      if (!isLinkUpRegion(data.region)) throw new LinkUpError(`LibreLinkUp sent this account to an unknown region (${String(data.region)}).`);
      region = data.region;
      continue;
    }
    if (body.status === 4) {
      // A pending step, e.g. new terms of use or privacy policy to accept.
      throw new LinkUpError("LibreLinkUp needs you to accept its updated terms first: open the LibreLinkUp app, sign in and accept, then try again.");
    }
    if (body.status === 2 || response.status === 401) throw new LinkUpError("LibreLinkUp didn't accept that email and password.");
    const token = data.authTicket?.token;
    const userId = data.user?.id;
    if (body.status !== 0 || !token || !userId) {
      throw new LinkUpError(`LibreLinkUp login failed: ${body.error?.message ?? `status ${body.status ?? response.status}`}`);
    }
    return {
      token,
      expiresAt: ticketExpiry(data.authTicket.expires),
      accountId: createHash("sha256").update(String(userId)).digest("hex"),
      region
    };
  }
  throw new LinkUpError("LibreLinkUp redirected the login more than once.");
}

// GET with the session; returns the data and the renewed ticket, if any.
export async function linkUpGet<T>(session: LinkUpSession, path: string): Promise<{ data: T; renewed: LinkUpSession | null }> {
  const response = await guardedFetch(url(session.region, path), {
    headers: { ...APP_HEADERS, authorization: `Bearer ${session.token}`, "account-id": session.accountId }
  });
  if (response.status === 401 || response.status === 403) {
    throw new ReconnectRequiredError("LibreLinkUp login expired or was revoked");
  }
  const body = await readJson<T>(response, path);
  if (body.status === 4) throw new ReconnectRequiredError("LibreLinkUp needs its updated terms accepted in the LibreLinkUp app");
  if (!response.ok || (body.status !== undefined && body.status !== 0) || body.data === undefined) {
    throw new LinkUpError(`LibreLinkUp ${path} failed (${response.status}): ${body.error?.message ?? "no data"}`);
  }
  const renewed = body.ticket?.token ? { ...session, token: body.ticket.token, expiresAt: ticketExpiry(body.ticket.expires) ?? session.expiresAt } : null;
  return { data: body.data, renewed };
}

export async function linkUpPatients(session: LinkUpSession): Promise<{ patients: LinkUpPatient[]; renewed: LinkUpSession | null }> {
  const { data, renewed } = await linkUpGet<any[]>(session, "/llu/connections");
  const patients = (Array.isArray(data) ? data : [])
    .filter((c) => c?.patientId)
    .map((c) => ({ patientId: String(c.patientId), name: [c.firstName, c.lastName].filter(Boolean).join(" ") || "Libre user" }));
  return { patients, renewed };
}

// "12/4/2026 8:15:03 AM" → "2026-12-04T08:15:00" (to the minute). Also takes
// ISO-like strings, in case the format changes.
export function linkUpTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  let y: number, mo: number, d: number, h: number, mi: number;
  const us = value.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?$/i);
  const iso = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (us) {
    [mo, d, y, h, mi] = [Number(us[1]), Number(us[2]), Number(us[3]), Number(us[4]), Number(us[5])];
    if (us[6]) {
      if (h < 1 || h > 12) return null;
      h = (h % 12) + (us[6].toUpperCase() === "PM" ? 12 : 0);
    }
  } else if (iso) {
    [y, mo, d, h, mi] = [Number(iso[1]), Number(iso[2]), Number(iso[3]), Number(iso[4]), Number(iso[5])];
  } else return null;
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59) return null;
  if (new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d) return null;
  return `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:00`;
}

export interface LinkUpReading {
  ts: string; // UTC ISO, to the minute
  localTime: string | null; // the phone's wall clock, to the minute
  value: number;
  context: "historic" | "current" | "logbook";
}

// Historic readings win over the latest/logbook value at the same minute,
// matching the CSV import.
const PRIORITY = { historic: 2, logbook: 1, current: 0 } as const;

export function readingsFromLinkUp(graph: any, logbook: unknown): LinkUpReading[] {
  const byMinute = new Map<string, LinkUpReading>();
  const add = (m: any, context: LinkUpReading["context"]) => {
    const utc = linkUpTime(m?.FactoryTimestamp);
    const value = typeof m?.ValueInMgPerDl === "number" ? m.ValueInMgPerDl : Number(m?.ValueInMgPerDl);
    if (!utc || !Number.isFinite(value) || value <= 0) return;
    const reading = { ts: `${utc}.000Z`, localTime: linkUpTime(m.Timestamp), value, context };
    const prev = byMinute.get(reading.ts);
    if (!prev || PRIORITY[context] > PRIORITY[prev.context]) byMinute.set(reading.ts, reading);
  };
  for (const m of graph?.graphData ?? []) add(m, "historic");
  for (const m of Array.isArray(logbook) ? logbook : []) add(m, "logbook");
  add(graph?.connection?.glucoseMeasurement, "current");
  return [...byMinute.values()].sort((a, b) => a.ts.localeCompare(b.ts));
}
