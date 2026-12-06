import { afterAll, afterEach, expect, test } from "bun:test";
import { SQL } from "bun";
import { createHash } from "node:crypto";
import { loadPostgresConfig } from "../../load/config";
import { assertAllowedOutgoingUrl } from "../wearables/security/network-guard";
import { LinkUpError, linkUpLogin, linkUpPatients, linkUpTime, readingsFromLinkUp } from "./linkup";
import { loadLinkUpConnection, saveLinkUpConnection, syncLinkUp } from "./linkup-sync";

// Runs against the ayuos_test database (test/setup.ts).
const config = loadPostgresConfig();
const sql = new SQL(config.connectionString);
const USER = "linkup-test-user";
const realFetch = globalThis.fetch;

afterEach(async () => {
  globalThis.fetch = realFetch;
  await sql`DELETE FROM ops.wearable_connections WHERE provider = 'libre'`;
  await sql`DELETE FROM timeseries.readings WHERE user_id = ${USER}`;
});
afterAll(() => sql.close());

interface Call {
  host: string;
  path: string;
  method: string;
  headers: Headers;
  body: any;
}

// Fake LibreLinkUp: answers by path; records every request.
function fakeLinkUp(routes: Record<string, (call: Call) => { status?: number; body: unknown }>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const call: Call = {
      host: url.hostname,
      path: url.pathname,
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body: init.body ? JSON.parse(String(init.body)) : null
    };
    calls.push(call);
    const route = Object.entries(routes).find(([pattern]) => new RegExp(`^${pattern}$`).test(`${call.host}${call.path}`));
    if (!route) return new Response("not found", { status: 404 });
    const { status = 200, body } = route[1](call);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return calls;
}

const measurement = (utc: string, local: string, value: number, extra: object = {}) => ({
  FactoryTimestamp: utc,
  Timestamp: local,
  ValueInMgPerDl: value,
  Value: value,
  GlucoseUnits: 1,
  ...extra
});

test("LibreLinkUp times: M/D/YYYY with AM/PM, to the minute", () => {
  expect(linkUpTime("12/4/2026 8:15:43 AM")).toBe("2026-12-04T08:15:00");
  expect(linkUpTime("12/4/2026 12:05:00 AM")).toBe("2026-12-04T00:05:00");
  expect(linkUpTime("12/4/2026 12:05:00 PM")).toBe("2026-12-04T12:05:00");
  expect(linkUpTime("2026-12-04T19:30:12Z")).toBe("2026-12-04T19:30:00");
  expect(linkUpTime("2/30/2026 8:00:00 AM")).toBeNull();
  expect(linkUpTime(undefined)).toBeNull();
});

test("graph, logbook and the live value become readings; historic wins a shared minute", () => {
  const readings = readingsFromLinkUp(
    {
      connection: { glucoseMeasurement: measurement("12/4/2026 10:31:12 AM", "12/4/2026 4:01:12 PM", 131, { TrendArrow: 3 }) },
      graphData: [
        measurement("12/4/2026 10:00:20 AM", "12/4/2026 3:30:20 PM", 120),
        measurement("12/4/2026 10:15:20 AM", "12/4/2026 3:45:20 PM", 125),
        measurement("12/4/2026 10:30:20 AM", "12/4/2026 4:00:20 PM", 0) // no value
      ]
    },
    [measurement("12/4/2026 10:15:59 AM", "12/4/2026 3:45:59 PM", 140), measurement("12/3/2026 9:00:00 PM", "12/4/2026 2:30:00 AM", 95)]
  );
  expect(readings.map((r) => [r.ts, r.localTime, r.value, r.context])).toEqual([
    ["2026-12-03T21:00:00.000Z", "2026-12-04T02:30:00", 95, "logbook"],
    ["2026-12-04T10:00:00.000Z", "2026-12-04T15:30:00", 120, "historic"],
    ["2026-12-04T10:15:00.000Z", "2026-12-04T15:45:00", 125, "historic"],
    ["2026-12-04T10:31:00.000Z", "2026-12-04T16:01:00", 131, "current"]
  ]);
});

test("login follows the region redirect and derives account-id from the user id", async () => {
  const calls = fakeLinkUp({
    "api.libreview.io/llu/auth/login": () => ({ body: { status: 0, data: { redirect: true, region: "eu" } } }),
    "api-eu.libreview.io/llu/auth/login": () => ({
      body: { status: 0, data: { user: { id: "user-123" }, authTicket: { token: "T1", expires: 1_800_000_000, duration: 15552000000 } } }
    }),
    "api-eu.libreview.io/llu/connections": () => ({
      body: { status: 0, data: [{ patientId: "p-1", firstName: "Zel", lastName: "Nyx" }], ticket: { token: "T2", expires: 1_800_000_100 } }
    })
  });
  const session = await linkUpLogin("me@example.com", "secret");
  expect(session).toMatchObject({ token: "T1", region: "eu", accountId: createHash("sha256").update("user-123").digest("hex") });
  expect(session.expiresAt?.toISOString()).toBe(new Date(1_800_000_000 * 1000).toISOString());
  expect(calls.map((c) => c.host)).toEqual(["api.libreview.io", "api-eu.libreview.io"]);
  expect(calls[0].body).toEqual({ email: "me@example.com", password: "secret" });
  expect(calls[0].headers.get("product")).toBe("llu.android");

  const { patients, renewed } = await linkUpPatients(session);
  expect(patients).toEqual([{ patientId: "p-1", name: "Zel Nyx" }]);
  expect(renewed?.token).toBe("T2");
  expect(calls[2].headers.get("authorization")).toBe("Bearer T1");
  expect(calls[2].headers.get("account-id")).toBe(session.accountId);
});

test("login failures say what to do", async () => {
  fakeLinkUp({ "api.libreview.io/llu/auth/login": () => ({ body: { status: 2, error: { message: "notAuthenticated" } } }) });
  await expect(linkUpLogin("a@b.c", "wrong")).rejects.toThrow(/didn't accept that email and password/);
  fakeLinkUp({ "api.libreview.io/llu/auth/login": () => ({ body: { status: 4, data: { step: { type: "tou" } } } }) });
  await expect(linkUpLogin("a@b.c", "pw")).rejects.toThrow(/accept its updated terms/);
  fakeLinkUp({ "api.libreview.io/llu/auth/login": () => ({ body: { status: 0, data: { redirect: true, region: "evil.example.com" } } }) });
  await expect(linkUpLogin("a@b.c", "pw")).rejects.toBeInstanceOf(LinkUpError);
  fakeLinkUp({ "api.libreview.io/llu/auth/login": () => ({ status: 429, body: { status: 429 } }) });
  await expect(linkUpLogin("a@b.c", "pw")).rejects.toThrow(/limiting requests/);
});

test("the network guard allows LibreLinkUp's hosts and no look-alikes", () => {
  for (const host of ["api.libreview.io", "api-eu.libreview.io", "api-us.libreview.io", "api-eu2.libreview.io"]) {
    expect(() => assertAllowedOutgoingUrl(`https://${host}/llu/connections`)).not.toThrow();
  }
  expect(() => assertAllowedOutgoingUrl("https://api-xx.libreview.io/llu/connections")).toThrow();
  expect(() => assertAllowedOutgoingUrl("https://libreview.io.example.com/llu/connections")).toThrow();
});

const SESSION = { token: "T1", expiresAt: new Date("2027-01-01T00:00:00Z"), accountId: "acct", region: "eu" as const };

test("a sync stores readings, keeps the renewed ticket, and a second sync adds nothing twice", async () => {
  await saveLinkUpConnection(sql, SESSION, { patientId: "p-1", name: "Zel Nyx" });
  const calls = fakeLinkUp({
    "api-eu.libreview.io/llu/connections/p-1/graph": () => ({
      body: {
        status: 0,
        data: {
          connection: { glucoseMeasurement: measurement("12/4/2026 10:31:12 AM", "12/4/2026 4:01:12 PM", 131) },
          graphData: [measurement("12/4/2026 10:00:20 AM", "12/4/2026 3:30:20 PM", 120)]
        },
        ticket: { token: "T2", expires: 1_900_000_000 }
      }
    }),
    "api-eu.libreview.io/llu/connections/p-1/logbook": () => ({ body: { status: 0, data: [] } })
  });

  const now = new Date("2026-12-04T10:40:00Z");
  expect(await syncLinkUp(config, USER, now)).toEqual({ readings: 2 });
  expect(await syncLinkUp(config, USER, now)).toEqual({ readings: 2 });
  expect(calls.filter((c) => c.path.endsWith("/graph")).map((c) => c.headers.get("authorization"))).toEqual(["Bearer T1", "Bearer T2"]);

  const rows = await sql`SELECT ts, value, context, source_device, source_local_ts::text AS local FROM timeseries.readings WHERE user_id = ${USER} ORDER BY ts`;
  expect(rows.map((r: any) => [new Date(r.ts).toISOString(), r.value, r.context, r.source_device, r.local])).toEqual([
    ["2026-12-04T10:00:00.000Z", 120, "historic", "LibreLinkUp", "2026-12-04 15:30:00"],
    ["2026-12-04T10:31:00.000Z", 131, "current", "LibreLinkUp", "2026-12-04 16:01:00"]
  ]);
  const saved = await loadLinkUpConnection(sql);
  expect(saved?.session.token).toBe("T2");
  expect(saved?.lastSyncedAt?.toISOString()).toBe(now.toISOString());
});

test("a refused ticket marks the login as needing reconnect; no connection is a skip", async () => {
  expect(await syncLinkUp(config, USER)).toEqual({ skipped: "not connected" });
  await saveLinkUpConnection(sql, SESSION, { patientId: "p-1", name: "Zel Nyx" });
  fakeLinkUp({ "api-eu.libreview.io/llu/connections/p-1/graph": () => ({ status: 401, body: { status: 401 } }) });
  await expect(syncLinkUp(config, USER)).rejects.toThrow(/expired or was revoked/);
  expect((await loadLinkUpConnection(sql))?.status).toBe("needs_reconnect");
  await expect(syncLinkUp(config, USER)).rejects.toThrow(/Reconnect/);
});

test("a long gap since the last sync is reported", async () => {
  await saveLinkUpConnection(sql, SESSION, { patientId: "p-1", name: "Zel Nyx" });
  await sql`UPDATE ops.wearable_connections SET last_synced_at = '2026-12-03T00:00:00Z' WHERE provider = 'libre'`;
  fakeLinkUp({
    "api-eu.libreview.io/llu/connections/p-1/graph": () => ({ body: { status: 0, data: { graphData: [] } } }),
    "api-eu.libreview.io/llu/connections/p-1/logbook": () => ({ body: { status: 0, data: [] } })
  });
  expect(await syncLinkUp(config, USER, new Date("2026-12-04T10:00:00Z"))).toEqual({ readings: 0, gapHours: 34 });
});
