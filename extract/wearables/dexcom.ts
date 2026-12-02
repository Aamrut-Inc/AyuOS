import type { WearableConnectionStore } from "../../load/wearable-connections";
import type { WearableRecord } from "../../load/wearable-records";
import { providerGet } from "./api";
import type { DataTypeSpec, PushReading } from "./readings";

// Dexcom API v3 → AyuOS (developer.dexcom.com, read 2026-12-02).
//
// - Glucose readings (EGVs, one every 5 minutes) become `cgm_glucose`
//   readings in mg/dL. They are only readings, like Oura's heart rate: too
//   dense to keep each one as a document too.
// - Events, calibrations, alerts and devices are kept whole in
//   wearables.records; logged carbs, insulin and fingerstick values also
//   become readings.
// - CGM glucose is measured in the fluid under the skin and lags blood
//   glucose, so it is never stored under the lab/fingerstick name.
//
// Dexcom quirks handled here: timestamps are UTC written without a "Z" (both
// in queries and in records), a request may span at most 30 days, all values
// are mg/dL, and mobile-app data arrives 1 h (US) to 3 h (elsewhere) late,
// which the sync's 3-day overlap covers.

const DAY_MS = 24 * 60 * 60 * 1000;
// Dexcom answers 400 to windows longer than 30 days; stay just under.
const WINDOW_MS = 29 * DAY_MS;
// Glucose molar mass 180.156 g/mol: 1 mmol/L = 18.0156 mg/dL.
const MGDL_PER_MMOL = 18.0156;
const SELF = "/v3/users/self";

interface Envelope<T> {
  recordType?: string;
  userId?: string;
  records?: T[];
}

type RangeKey = "egvs" | "events" | "calibrations";

// Query parameters: UTC, to the second, no zone suffix.
export function dexcomQueryTime(d: Date): string {
  return d.toISOString().slice(0, 19);
}

// Record timestamps as UTC ISO strings. Without this, "2026-10-16T22:15:03"
// would be read in the Mac's own time zone.
export function dexcomUtc(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const date = new Date(zoned ? value : `${value}Z`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function toMgdl(value: unknown, unit: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return null;
  return typeof unit === "string" && /mmol/i.test(unit) ? Math.round(n * MGDL_PER_MMOL * 10) / 10 : n;
}

const READINGS: Record<string, (record: any, ts: string, push: PushReading) => void> = {
  egvs(r, ts, push) {
    const trend = typeof r.trend === "string" && r.trend !== "none" ? r.trend : null;
    push("cgm_glucose", ts, toMgdl(r.value, r.unit), "mg/dL", trend);
    const rateMgdl = typeof r.rateUnit === "string" && /mmol/i.test(r.rateUnit) ? toMgdl(r.trendRate, "mmol/L") : r.trendRate;
    push("cgm_glucose_trend_rate", ts, rateMgdl, "mg/dL/min");
  },
  events(r, ts, push) {
    if (r.eventStatus === "deleted") return;
    const subtype = typeof r.eventSubType === "string" && r.eventSubType !== "null" ? r.eventSubType : null;
    if (r.eventType === "carbs") push("carbs_intake", ts, r.value, "g");
    else if (r.eventType === "insulin") push("insulin_dose", ts, r.value, "units", subtype);
    else if (r.eventType === "bloodGlucose") push("blood_glucose", ts, toMgdl(r.value, r.unit), "mg/dL", "fingerstick_logged");
  },
  calibrations(r, ts, push) {
    push("blood_glucose", ts, toMgdl(r.value, r.unit), "mg/dL", "fingerstick_calibration");
  }
};

export function readingsFromDexcom(kind: string, records: any[], push: PushReading): void {
  const map = READINGS[kind];
  if (!map) return;
  for (const record of records) {
    const ts = dexcomUtc(record.systemTime);
    if (ts) map(record, ts, push);
  }
}

function dexcomRecord(record: any): WearableRecord {
  return {
    recordId: String(record.recordId),
    json: record,
    day: null,
    startTime: dexcomUtc(record.systemTime),
    endTime: null
  };
}

// Where a kind's data starts, so a first sync asks only for years that have
// data instead of ten years of empty 29-day windows. null: no data of that
// kind at all.
async function dataStart(store: WearableConnectionStore, key: RangeKey): Promise<number | null> {
  const range = await providerGet<Record<string, any>>(store, "dexcom", `${SELF}/dataRange`);
  const kind = range?.[key];
  if (!kind) return null;
  const first = dexcomUtc(kind.start?.systemTime);
  // A day of slack for device clock drift.
  return first ? Date.parse(first) - DAY_MS : 0;
}

export async function fetchWindowed(
  store: WearableConnectionStore,
  path: string,
  rangeKey: RangeKey,
  start: Date,
  end: Date
): Promise<any[]> {
  const first = await dataStart(store, rangeKey);
  if (first === null) return [];
  const all: any[] = [];
  for (let from = Math.max(start.getTime(), first); from < end.getTime(); from += WINDOW_MS) {
    const to = Math.min(from + WINDOW_MS, end.getTime());
    const page = await providerGet<Envelope<any>>(store, "dexcom", path, {
      startDate: dexcomQueryTime(new Date(from)),
      endDate: dexcomQueryTime(new Date(to))
    });
    all.push(...(page.records ?? []));
  }
  return all;
}

function windowed(name: string, rangeKey: RangeKey, keepDocuments: boolean): DataTypeSpec {
  return {
    name,
    history: "window",
    fetch: (store, start, end) => fetchWindowed(store, `${SELF}/${name}`, rangeKey, start, end),
    ...(keepDocuments ? { record: dexcomRecord } : {}),
    readings: (records, push) => readingsFromDexcom(name, records, push)
  };
}

export const DEXCOM_TYPES: DataTypeSpec[] = [
  windowed("egvs", "egvs", false),
  windowed("events", "events", true),
  windowed("calibrations", "calibrations", true),
  // Alerts aren't in dataRange; they exist only alongside glucose data.
  windowed("alerts", "egvs", true),
  {
    name: "devices",
    history: "snapshot",
    fetch: async (store) => (await providerGet<Envelope<any>>(store, "dexcom", `${SELF}/devices`)).records ?? [],
    record: (device) => ({
      recordId: `${device.transmitterGeneration ?? "unknown"}:${device.transmitterId ?? device.displayDevice ?? "device"}`,
      json: device,
      day: null,
      startTime: dexcomUtc(device.lastUploadDate),
      endTime: null
    }),
    readings: () => {}
  }
];
