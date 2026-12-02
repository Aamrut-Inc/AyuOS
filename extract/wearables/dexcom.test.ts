import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { SQL } from "bun";
import { loadPostgresConfig } from "../../load/config";
import { WearableConnectionStore } from "../../load/wearable-connections";
import { dexcomQueryTime, dexcomUtc, readingsFromDexcom, toMgdl } from "./dexcom";
import { readingCollector } from "./readings";
import { assertAllowedOutgoingUrl } from "./security/network-guard";
import { syncProvider } from "./sync";

const realFetch = globalThis.fetch;
const sql = new SQL(loadPostgresConfig().connectionString);

beforeEach(() => {
  process.env.DEXCOM_CLIENT_ID = "test-client";
  process.env.DEXCOM_CLIENT_SECRET = "test-secret";
  process.env.DEXCOM_REGION = "sandbox";
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await sql`DELETE FROM ops.wearable_connections`;
  await sql`DELETE FROM ops.wearable_sync_state`;
  await sql`DELETE FROM wearables.records`;
  await sql`DELETE FROM timeseries.readings WHERE user_id LIKE 'test-%'`;
});
afterAll(() => sql.close());

function collect(kind: string, records: any[]) {
  const { readings, push } = readingCollector("test-user", "dexcom");
  readingsFromDexcom(kind, records, push);
  return readings.map((r) => [r.metricType, r.ts, r.value, r.unit, r.context]);
}

test("Dexcom times without a zone are UTC, not the Mac's local time", () => {
  expect(dexcomUtc("2026-10-16T22:15:03.172")).toBe("2026-10-16T22:15:03.172Z");
  expect(dexcomUtc("2026-10-16T22:15:03+05:30")).toBe("2026-10-16T16:45:03.000Z");
  expect(dexcomUtc(null)).toBeNull();
  expect(dexcomQueryTime(new Date("2026-10-01T05:06:07.890Z"))).toBe("2026-10-01T05:06:07");
});

test("glucose is stored in mg/dL whatever unit it arrives in", () => {
  expect(toMgdl(105, "mg/dL")).toBe(105);
  expect(toMgdl("5.5", "mmol/L")).toBe(99.1);
  expect(toMgdl(null, "mg/dL")).toBeNull();
  expect(toMgdl("", "mg/dL")).toBeNull();
});

test("EGVs become cgm_glucose with the trend arrow; missing values are dropped", () => {
  expect(
    collect("egvs", [
      { systemTime: "2026-10-11T10:00:00", value: 105, unit: "mg/dL", trend: "flat", trendRate: 0.4, rateUnit: "mg/dL/min" },
      { systemTime: "2026-10-11T10:05:00", value: null, unit: "mg/dL", status: "low", trend: "none", trendRate: null }
    ])
  ).toEqual([
    ["cgm_glucose", "2026-10-11T10:00:00.000Z", 105, "mg/dL", "flat"],
    ["cgm_glucose_trend_rate", "2026-10-11T10:00:00.000Z", 0.4, "mg/dL/min", null]
  ]);
});

test("logged carbs, insulin and fingersticks become readings; deleted events don't", () => {
  expect(
    collect("events", [
      { systemTime: "2026-10-11T08:00:00", eventStatus: "created", eventType: "carbs", eventSubType: null, value: "45", unit: "grams" },
      { systemTime: "2026-10-11T08:01:00", eventStatus: "created", eventType: "insulin", eventSubType: "fastActing", value: "4", unit: "units" },
      { systemTime: "2026-10-11T08:02:00", eventStatus: "created", eventType: "bloodGlucose", value: "112", unit: "mg/dL" },
      { systemTime: "2026-10-11T08:03:00", eventStatus: "deleted", eventType: "carbs", value: "30", unit: "grams" },
      { systemTime: "2026-10-11T08:04:00", eventStatus: "created", eventType: "exercise", eventSubType: "light", value: "20", unit: "minutes" }
    ])
  ).toEqual([
    ["carbs_intake", "2026-10-11T08:00:00.000Z", 45, "g", null],
    ["insulin_dose", "2026-10-11T08:01:00.000Z", 4, "units", "fastActing"],
    ["blood_glucose", "2026-10-11T08:02:00.000Z", 112, "mg/dL", "fingerstick_logged"]
  ]);
  expect(collect("calibrations", [{ systemTime: "2026-10-11T07:00:00", value: 98, unit: "mg/dL" }])).toEqual([
    ["blood_glucose", "2026-10-11T07:00:00.000Z", 98, "mg/dL", "fingerstick_calibration"]
  ]);
});

test("the network guard allows every Dexcom region and nothing else", () => {
  for (const host of ["api.dexcom.com", "api.dexcom.eu", "api.dexcom.jp", "sandbox-api.dexcom.com"]) {
    expect(() => assertAllowedOutgoingUrl(`https://${host}/v3/users/self/egvs`)).not.toThrow();
  }
  expect(() => assertAllowedOutgoingUrl("https://dexcom.example.com/v3/users/self/egvs")).toThrow();
});

// Fake Dexcom sandbox: glucose from 1 Sep, events from 5 Oct, no calibrations.
function fakeDexcom() {
  const calls: { path: string; host: string; startDate: string | null; endDate: string | null }[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    calls.push({ path: url.pathname, host: url.hostname, startDate: url.searchParams.get("startDate"), endDate: url.searchParams.get("endDate") });
    const inWindow = (t: string) => url.searchParams.get("startDate")! <= t && t < url.searchParams.get("endDate")!;
    switch (url.pathname) {
      case "/v3/oauth2/token":
        return Response.json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 7200 });
      case "/v3/users/self/dataRange":
        return Response.json({
          recordType: "dataRange",
          egvs: { start: { systemTime: "2026-09-01T00:00:00" }, end: { systemTime: "2026-10-11T10:00:00" } },
          events: { start: { systemTime: "2026-10-05T00:00:00" }, end: { systemTime: "2026-10-11T08:00:00" } },
          calibrations: null
        });
      case "/v3/users/self/egvs":
        return Response.json({
          recordType: "egv",
          records: inWindow("2026-10-11T10:00:00")
            ? [{ recordId: "e1", systemTime: "2026-10-11T10:00:00", value: 105, unit: "mg/dL", trend: "flat", trendRate: 0.4, rateUnit: "mg/dL/min" }]
            : []
        });
      case "/v3/users/self/events":
        return Response.json({
          recordType: "events",
          records: inWindow("2026-10-11T08:00:00")
            ? [{ recordId: "ev1", systemTime: "2026-10-11T08:00:00", eventStatus: "created", eventType: "carbs", value: "45", unit: "grams" }]
            : []
        });
      case "/v3/users/self/devices":
        return Response.json({ recordType: "device", records: [{ transmitterGeneration: "g7", transmitterId: "T1", lastUploadDate: "2026-10-11T10:30:00" }] });
      default:
        return Response.json({ records: [] });
    }
  }) as typeof fetch;
  return calls;
}

test("a Dexcom sync asks only for months with data, in <30-day windows, and saves everything", async () => {
  const calls = fakeDexcom();
  const store = new WearableConnectionStore(loadPostgresConfig());
  try {
    // An expired token: the sync must renew it first, against the sandbox.
    await store.save("dexcom", { accessToken: "old", refreshToken: "r", expiresAt: new Date(Date.now() - 1000), scope: null });
    const now = new Date("2026-10-12T00:00:00Z");
    const result = await syncProvider(store, "dexcom", "test-user", now);

    expect(calls.every((c) => c.host === "sandbox-api.dexcom.com")).toBe(true);
    expect(calls.filter((c) => c.path === "/v3/oauth2/token")).toHaveLength(1);

    // First sync starts at the data's first day (less a day), not ten years back.
    const egvCalls = calls.filter((c) => c.path === "/v3/users/self/egvs");
    expect(egvCalls.map((c) => [c.startDate, c.endDate])).toEqual([
      ["2026-08-31T00:00:00", "2026-09-29T00:00:00"],
      ["2026-09-29T00:00:00", "2026-10-12T00:00:00"]
    ]);
    // No calibrations exist, so none are requested.
    expect(calls.some((c) => c.path === "/v3/users/self/calibrations")).toBe(false);
    expect(result.skipped).toEqual([]);

    const rows = await sql`SELECT metric_type, ts, value, unit FROM timeseries.readings WHERE user_id = 'test-user' ORDER BY metric_type`;
    expect(rows.map((r: any) => [r.metric_type, new Date(r.ts).toISOString(), r.value, r.unit])).toEqual([
      ["carbs_intake", "2026-10-11T08:00:00.000Z", 45, "g"],
      ["cgm_glucose", "2026-10-11T10:00:00.000Z", 105, "mg/dL"],
      ["cgm_glucose_trend_rate", "2026-10-11T10:00:00.000Z", 0.4, "mg/dL/min"]
    ]);
    const docs = await sql`SELECT data_type, record_id FROM wearables.records WHERE provider = 'dexcom' ORDER BY data_type`;
    expect(docs.map((d: any) => [d.data_type, d.record_id])).toEqual([
      ["devices", "g7:T1"],
      ["events", "ev1"]
    ]);
    expect((await store.lastSyncedAt("dexcom"))?.toISOString()).toBe(now.toISOString());

    // The next sync resumes 3 days back, not from the start of the data.
    calls.length = 0;
    await syncProvider(store, "dexcom", "test-user", new Date("2026-10-13T00:00:00Z"));
    expect(calls.filter((c) => c.path === "/v3/users/self/egvs").map((c) => c.startDate)).toEqual(["2026-10-09T00:00:00"]);
  } finally {
    await store.close();
  }
});
