import { expect, test } from "bun:test";
import { glucoseFromExportXml, glucoseFromRecordLine } from "./parse-vitals";

const line = (attrs: string) => ` <Record type="HKQuantityTypeIdentifierBloodGlucose" ${attrs}/>`;

test("CGM apps' glucose becomes cgm_glucose; meters' becomes blood_glucose", () => {
  const cgm = glucoseFromRecordLine(
    line('sourceName="Dexcom G7" unit="mg/dL" creationDate="2026-10-01 08:20:00 +0530" startDate="2026-10-01 08:15:00 +0530" endDate="2026-10-01 08:15:00 +0530" value="104"'),
    "test-user"
  );
  expect(cgm).toMatchObject({ metricType: "cgm_glucose", ts: "2026-10-01T02:45:00.000Z", value: 104, unit: "mg/dL", sourceProvider: "apple_health", context: "Dexcom G7" });

  const meter = glucoseFromRecordLine(line('sourceName="Accu-Chek" unit="mg/dL" startDate="2026-10-01 09:00:00 +0000" value="121"'), "test-user");
  expect(meter).toMatchObject({ metricType: "blood_glucose", ts: "2026-10-01T09:00:00.000Z", value: 121 });
});

test("Apple's mmol/L unit is converted to mg/dL and app names are decoded", () => {
  const reading = glucoseFromRecordLine(
    line('sourceName="FreeStyle LibreLink &amp; Co" unit="mmol&lt;180.1558800000541&gt;/L" startDate="2026-10-01 09:00:00 +0000" value="6.1"'),
    "test-user"
  );
  expect(reading).toMatchObject({ metricType: "cgm_glucose", value: 109.9, unit: "mg/dL", context: "FreeStyle LibreLink & Co" });
});

test("other records and broken glucose lines are ignored", () => {
  expect(glucoseFromRecordLine(' <Record type="HKQuantityTypeIdentifierHeartRate" unit="count/min" startDate="2026-10-01 09:00:00 +0000" value="61"/>', "u")).toBeNull();
  expect(glucoseFromRecordLine(line('unit="mg/dL" startDate="yesterday" value="100"'), "u")).toBeNull();
  expect(glucoseFromRecordLine(line('unit="mg/dL" startDate="2026-10-01 09:00:00 +0000" value=""'), "u")).toBeNull();
});

test("export.xml is read as a stream, even when a record is split across chunks", async () => {
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<HealthData>",
    line('sourceName="LibreLink" unit="mg/dL" startDate="2026-10-01 09:00:00 +0000" value="100"'),
    line('sourceName="LibreLink" unit="mg/dL" startDate="2026-10-01 09:15:00 +0000" value="110"'),
    // The same value exported twice is kept once.
    line('sourceName="LibreLink" unit="mg/dL" startDate="2026-10-01 09:15:00 +0000" value="110"'),
    "</HealthData>"
  ].join("\n");
  async function* chunks() {
    for (let i = 0; i < xml.length; i += 37) yield Buffer.from(xml.slice(i, i + 37));
  }
  const readings = await glucoseFromExportXml(chunks(), "test-user");
  expect(readings.map((r) => [r.metricType, r.ts, r.value])).toEqual([
    ["cgm_glucose", "2026-10-01T09:00:00.000Z", 100],
    ["cgm_glucose", "2026-10-01T09:15:00.000Z", 110]
  ]);
});
