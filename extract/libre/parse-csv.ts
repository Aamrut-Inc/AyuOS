import { toMgdl } from "../wearables/dexcom";

// FreeStyle Libre → AyuOS, from the CSV LibreView exports (libreview.com →
// Glucose History → Download glucose data). The LibreLink app writes nothing
// to Apple Health for many users and Abbott has no public API, so this file
// is the only way in.
//
// The file: one title line ("Glucose Data,Generated on,…"), then a header row
// starting "Device,Serial Number,Device Timestamp,Record Type,…", then one row
// per event. Each row fills only the column(s) for its kind:
//   Historic Glucose   sensor glucose stored every 15 min (5 on Libre 3)
//   Scan Glucose       sensor glucose at the moment the sensor was scanned
//   Strip Glucose      fingerstick from a Libre reader's built-in meter
//   Ketone             blood ketone strip, mmol/L
//   Rapid-/Long-Acting Insulin (units), Carbohydrates (grams)   logged by hand
// Glucose columns name their unit in the header ("mg/dL" or "mmol/L").
//
// Quirks handled here:
// - "Device Timestamp" is the phone's/reader's local wall-clock time with no
//   zone. It stays local here; the importer turns it into UTC.
// - The date is MM-DD-YYYY in US exports and DD-MM-YYYY elsewhere, with no
//   marker. The order is read off the data (a day above 12); if no row says,
//   12-hour AM/PM times mean the US order.
// - Meal/Correction/User Change Insulin are a Libre reader's breakdown of the
//   rapid-acting dose already counted, so they're skipped. Carbohydrate
//   "servings" have no fixed gram size and are skipped too.
// - LO/HI and other non-numeric values are skipped.

export interface LibreReading {
  metricType: "cgm_glucose" | "blood_glucose" | "blood_ketone" | "insulin_dose" | "carbs_intake";
  // Local wall-clock time, "YYYY-MM-DDTHH:MM:SS", no zone.
  localTime: string;
  value: number;
  unit: string;
  // "FreeStyle LibreLink", "FreeStyle Libre 2", …
  device: string | null;
  // historic | scan | fingerstick | fastActing | longActing | null
  context: string | null;
}

export type DateOrder = "MDY" | "DMY" | "YMD";

export interface LibreParseResult {
  readings: LibreReading[];
  dateOrder: DateOrder | null;
  // Rows with data whose timestamp couldn't be read.
  badTimestamps: number;
}

// RFC 4180: quoted fields may hold the delimiter, quotes ("") and newlines
// (the Notes column can).
export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const COLUMNS = {
  device: /^device$/i,
  timestamp: /^device timestamp$/i,
  historic: /^historic glucose\b/i,
  scan: /^scan glucose\b/i,
  strip: /^strip glucose\b/i,
  ketone: /^ketone\b/i,
  rapid: /^rapid-acting insulin \(units\)$/i,
  long: /^long-acting insulin( value)? \(units\)$/i,
  carbs: /^carbohydrates \(grams\)$/i
};
type Column = keyof typeof COLUMNS;

function findHeader(text: string): { rows: string[][]; headerAt: number } | null {
  for (const delimiter of [",", ";", "\t"]) {
    const rows = parseCsv(text, delimiter);
    const headerAt = rows.slice(0, 10).findIndex((r) => r.some((c) => COLUMNS.timestamp.test(c.trim())));
    if (headerAt !== -1) return { rows, headerAt };
  }
  return null;
}

function number(raw: string | undefined): number | null {
  const s = raw?.trim() ?? "";
  if (!s) return null;
  const n = Number(/^-?\d+,\d+$/.test(s) ? s.replace(",", ".") : s);
  return Number.isFinite(n) ? n : null;
}

interface RawTime {
  a: number; b: number; year: number; hour: number; minute: number; second: number;
  ampm: "AM" | "PM" | null; ymd: boolean;
}

const TIME = /^(\d{1,4})[-/.](\d{1,2})[-/.](\d{1,4})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/;

function readTime(raw: string): RawTime | null {
  const m = raw.trim().match(TIME);
  if (!m) return null;
  const ymd = m[1].length === 4;
  if (!ymd && m[3].length !== 4) return null;
  return {
    a: Number(ymd ? m[2] : m[1]),
    b: Number(ymd ? m[3] : m[2]),
    year: Number(ymd ? m[1] : m[3]),
    hour: Number(m[4]),
    minute: Number(m[5]),
    second: Number(m[6] ?? 0),
    ampm: m[7] ? (m[7].toUpperCase() as "AM" | "PM") : null,
    ymd
  };
}

// Which of a and b is the month, from the whole file.
export function detectDateOrder(times: RawTime[]): DateOrder | null {
  if (times.length === 0) return null;
  if (times.every((t) => t.ymd)) return "YMD";
  const dayFirst = times.some((t) => !t.ymd && t.a > 12);
  const monthFirst = times.some((t) => !t.ymd && t.b > 12);
  if (dayFirst && monthFirst) throw new Error("Can't tell the date format: some rows look like DD-MM and others like MM-DD.");
  if (dayFirst) return "DMY";
  if (monthFirst) return "MDY";
  return times.some((t) => t.ampm) ? "MDY" : "DMY";
}

const pad = (n: number) => String(n).padStart(2, "0");

function localTime(t: RawTime, order: DateOrder): string | null {
  const [month, day] = order === "DMY" ? [t.b, t.a] : [t.a, t.b];
  let hour = t.hour;
  if (t.ampm) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (t.ampm === "PM" ? 12 : 0);
  }
  if (month < 1 || month > 12 || day < 1 || hour > 23 || t.minute > 59 || t.second > 59) return null;
  // Rejects 31 April, 29 February outside leap years, ….
  if (new Date(Date.UTC(t.year, month - 1, day)).getUTCDate() !== day) return null;
  return `${t.year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(t.minute)}:${pad(t.second)}`;
}

// Historic beats scan when both land on the same minute: one row per
// (metric, time) can be stored, and the historic value is the one LibreView
// itself charts.
const PRIORITY: Record<string, number> = { historic: 2, scan: 1 };

export function parseLibreCsv(text: string): LibreParseResult {
  const found = findHeader(text.replace(/^﻿/, ""));
  if (!found) {
    throw new Error('This doesn\'t look like a LibreView export: no "Device Timestamp" column. Download it from libreview.com → Glucose History → Download glucose data, in English.');
  }
  const { rows, headerAt } = found;
  const header = rows[headerAt].map((h) => h.trim());
  const col = {} as Record<Column, number>;
  const unit = {} as Record<Column, string>;
  for (const name of Object.keys(COLUMNS) as Column[]) {
    col[name] = header.findIndex((h) => COLUMNS[name].test(h));
    unit[name] = col[name] === -1 ? "" : header[col[name]];
  }
  if (col.historic === -1 && col.scan === -1) throw new Error('This LibreView export has no "Historic Glucose" or "Scan Glucose" column.');

  const body = rows.slice(headerAt + 1).filter((r) => r.some((c) => c.trim() !== ""));
  const times = body.map((r) => readTime(r[col.timestamp] ?? ""));
  const dateOrder = detectDateOrder(times.filter((t): t is RawTime => t !== null));

  const byKey = new Map<string, LibreReading>();
  let badTimestamps = 0;
  body.forEach((r, i) => {
    const t = times[i];
    const at = t && dateOrder ? localTime(t, dateOrder) : null;
    const device = col.device === -1 ? null : r[col.device]?.trim() || null;
    const pending: LibreReading[] = [];
    const add = (metricType: LibreReading["metricType"], value: number | null, unitName: string, context: string | null) => {
      if (value !== null && at) pending.push({ metricType, localTime: at, value, unit: unitName, device, context });
    };
    const glucose = (c: Column) => (col[c] === -1 ? null : toMgdl(number(r[col[c]]), /mmol/i.test(unit[c]) ? "mmol/L" : "mg/dL"));

    add("cgm_glucose", glucose("historic"), "mg/dL", "historic");
    add("cgm_glucose", glucose("scan"), "mg/dL", "scan");
    add("blood_glucose", glucose("strip"), "mg/dL", "fingerstick");
    // Ketone strips read in mmol/L; a header in any other unit is left alone.
    if (col.ketone !== -1 && /mmol/i.test(unit.ketone)) add("blood_ketone", number(r[col.ketone]), "mmol/L", null);
    if (col.rapid !== -1) add("insulin_dose", number(r[col.rapid]), "units", "fastActing");
    if (col.long !== -1) add("insulin_dose", number(r[col.long]), "units", "longActing");
    if (col.carbs !== -1) add("carbs_intake", number(r[col.carbs]), "g", null);

    if (!at) {
      // Count only rows that had something to store.
      const hasData = (Object.keys(COLUMNS) as Column[]).some((c) => c !== "device" && c !== "timestamp" && col[c] !== -1 && number(r[col[c]]) !== null);
      if (hasData) badTimestamps++;
      return;
    }
    for (const reading of pending) {
      const key = `${reading.metricType}|${reading.localTime}`;
      const prev = byKey.get(key);
      if (!prev || (PRIORITY[reading.context ?? ""] ?? 0) >= (PRIORITY[prev.context ?? ""] ?? 0)) byKey.set(key, reading);
    }
  });

  return { readings: [...byKey.values()], dateOrder, badTimestamps };
}
