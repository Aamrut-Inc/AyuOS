import { SQL } from "bun";
import type { PostgresConfig } from "../load/config";
import { escapeHtml, icon, layout } from "./pages";

// One page that reads across every source: hospital records (structured
// clinical tables), lab results from both the EHR and reviewed PDFs,
// wearable trends, and downloaded documents.

const e = (value: unknown) => escapeHtml(value === null || value === undefined ? "" : String(value));

function day(value: unknown): string {
  if (!value) return "";
  return new Date(value as string).toISOString().slice(0, 10);
}

function num(value: unknown): string {
  if (value === null || value === undefined) return "";
  const n = Number(value);
  return Number.isInteger(n) ? String(n) : n.toFixed(Math.abs(n) >= 100 ? 0 : Math.abs(n) >= 10 ? 1 : 2);
}

// Wearable metrics worth a glance; everything else stays on /data/wearables.
const WEARABLE_METRICS: Record<string, string> = {
  resting_heart_rate: "Resting heart rate",
  heart_rate: "Heart rate (all readings)",
  heart_rate_variability_sdnn: "HRV (SDNN)",
  heart_rate_variability_rmssd: "HRV (RMSSD)",
  steps: "Steps per day",
  oxygen_saturation: "Blood oxygen",
  skin_temperature_deviation: "Skin temperature deviation",
  respiratory_rate: "Respiratory rate",
  weight: "Weight"
};

function table(headers: string[], rows: string[][], empty: string): string {
  if (rows.length === 0) return `<p class="meta">${empty}</p>`;
  return `<table><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
    .join("")}</table>`;
}

export async function recordPage(config: PostgresConfig, userId: string | null): Promise<string> {
  const sql = new SQL(config.connectionString);
  try {
    const conditions = await sql`
      SELECT code_text, clinical_status, onset_text, recorded_date, source
      FROM clinical.condition
      ORDER BY (clinical_status = 'active') DESC NULLS LAST, coalesce(onset_datetime, recorded_date) DESC NULLS LAST
    `;
    const medications = await sql`
      SELECT medication_text, dosage_text, status, authored_on, source
      FROM clinical.medication_request
      ORDER BY (status = 'active') DESC NULLS LAST, authored_on DESC NULLS LAST
    `;
    const allergies = await sql`
      SELECT substance_text, criticality, reactions, clinical_status, source
      FROM clinical.allergy_intolerance ORDER BY substance_text
    `;
    const encounters = await sql`
      SELECT period_start, class_display, class_code, type_text, service_provider_name, location_names, source
      FROM clinical.encounter ORDER BY period_start DESC NULLS LAST LIMIT 15
    `;

    // Lab results from the hospital (laboratory Observations) and from
    // reviewed PDFs, grouped by LOINC code when known, else by name.
    const labs = await sql`
      WITH ehr AS (
        SELECT coalesce(c.display, 'Observation') AS name, c.code AS loinc,
               o.value_quantity_value AS value_num, o.value_text, o.value_quantity_unit AS unit,
               o.effective_datetime AS at, 'EHR (' || o.source || ')' AS origin,
               f.json #>> '{interpretation,0,coding,0,code}' AS flag,
               (f.json #>> '{referenceRange,0,low,value}') AS ref_low, (f.json #>> '{referenceRange,0,high,value}') AS ref_high
        FROM clinical.observation o
        LEFT JOIN clinical.fhir_resources f ON f.id = o.fhir_resource_id
        LEFT JOIN LATERAL (
          SELECT display, CASE WHEN system = 'http://loinc.org' THEN code END AS code
          FROM clinical.observation_code_coding
          WHERE observation_id = o.id
          ORDER BY (system = 'http://loinc.org') DESC
          LIMIT 1
        ) c ON true
        WHERE 'laboratory' = ANY (o.category_codes)
      ),
      pdf AS (
        SELECT analyte_name, loinc_code, value_num, value_text, unit,
               collected_date::timestamptz, 'Lab PDF', flag, ref_low::text, ref_high::text
        FROM labs.results WHERE status = 'confirmed'
      ),
      all_results AS (SELECT * FROM ehr UNION ALL SELECT * FROM pdf),
      ranked AS (
        SELECT *, coalesce(loinc, lower(name)) AS test_key,
               row_number() OVER (PARTITION BY coalesce(loinc, lower(name)) ORDER BY at DESC NULLS LAST) AS rn,
               count(*) OVER (PARTITION BY coalesce(loinc, lower(name))) AS n
        FROM all_results
      )
      SELECT name, loinc, value_num, value_text, unit, at, origin, n, flag,
             CASE WHEN ref_low ~ '^-?[0-9.]+$' THEN ref_low::numeric END AS ref_low,
             CASE WHEN ref_high ~ '^-?[0-9.]+$' THEN ref_high::numeric END AS ref_high
      FROM ranked WHERE rn = 1 ORDER BY name
    `;

    const wearables = userId
      ? await sql`
          WITH daily AS (
            SELECT metric_type, source_provider, date_trunc('day', ts) AS d,
                   CASE WHEN metric_type = 'steps' THEN sum(value) ELSE avg(value) END AS v,
                   min(unit) AS unit
            FROM timeseries.readings
            WHERE user_id = ${userId} AND metric_type = ANY (${sql.array(Object.keys(WEARABLE_METRICS), "text")})
              AND ts > now() - interval '120 days'
            GROUP BY 1, 2, 3
          )
          SELECT metric_type, source_provider, min(unit) AS unit,
                 (array_agg(v ORDER BY d DESC))[1] AS latest, max(d) AS latest_day,
                 avg(v) FILTER (WHERE d > now() - interval '7 days') AS avg7,
                 avg(v) FILTER (WHERE d > now() - interval '30 days') AS avg30
          FROM daily GROUP BY 1, 2 ORDER BY 1, 2
        `
      : [];

    const documents = await sql`
      SELECT a.id, a.title, a.content_type, a.size_bytes, a.resource_type, a.error, a.fetched_at,
             d.date AS doc_date
      FROM clinical.fhir_attachments a
      LEFT JOIN clinical.document_reference d ON d.source = a.source AND d.resource_id = a.resource_id
      ORDER BY coalesce(d.date, a.fetched_at) DESC LIMIT 50
    `;
    const labPdfs = await sql`
      SELECT id, filename, collected_date, status FROM labs.documents ORDER BY collected_date DESC NULLS LAST
    `;

    const [patient] = await sql`
      SELECT given_names, family_name, birth_date::text AS birth_date FROM clinical.patient
      WHERE source NOT LIKE '%sandbox%' LIMIT 1`;
    const hospitalsOnFile = await sql`SELECT DISTINCT source FROM clinical.fhir_resources WHERE is_current`;
    const devices = [...new Set((wearables as any[]).map((w) => w.source_provider as string))];

    const sourceName = (s: string) => (s === "epic_sandbox" ? "Epic sandbox" : s.replace(/_/g, " "));
    const originName = (o: string) => (o === "Lab PDF" ? "Lab report" : o.replace(/^EHR \((.*)\)$/, (_, s) => sourceName(s)));
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const nice = (v: unknown, withYear = true) => {
      if (!v) return "";
      const d = new Date(v as string);
      return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${withYear ? ` ${d.getUTCFullYear()}` : ""}`;
    };
    const rowItem = (title: string, meta: string) => `<div class="rowi"><span class="rowi-title">${title}</span>${meta ? `<span class="rowi-meta">${meta}</span>` : ""}</div>`;
    const listCard = (label: string, count: number, rows: string[], empty: string, link = "") =>
      `<section class="card tight"><div class="card-label"><span>${label}</span><span>${link || (count ? count : "")}</span></div>${rows.length ? rows.join("") : `<div class="empty-line">${empty}</div>`}</section>`;
    const emptyHospital = `Nothing yet — <a href="/hospitals">add your hospital</a> to fill this in`;

    const conditionRows = conditions.slice(0, 8).map((c: any) =>
      rowItem(e(c.code_text), [c.clinical_status && c.clinical_status !== "active" ? e(c.clinical_status) : "", c.onset_text ? `Since ${e(c.onset_text)}` : c.recorded_date ? `Recorded ${nice(c.recorded_date)}` : "", e(sourceName(c.source))].filter(Boolean).join(" · "))
    );
    const medRows = medications.slice(0, 8).map((m: any) =>
      rowItem(e(m.medication_text), [e(m.dosage_text), m.authored_on ? `since ${nice(m.authored_on)}` : "", m.status && m.status !== "active" ? e(m.status) : "", e(sourceName(m.source))].filter(Boolean).join(" · "))
    );
    const allergyRows = allergies.map((a: any) =>
      `<div class="rowi"><span style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><span class="rowi-title">${e(a.substance_text)}</span>${(a.reactions ?? []).slice(0, 2).map((r: string) => `<span class="flag low">${e(r)}</span>`).join("")}</span><span class="rowi-meta">${[a.criticality ? `${e(a.criticality)} criticality` : "", a.clinical_status && a.clinical_status !== "active" ? e(a.clinical_status) : "", e(sourceName(a.source))].filter(Boolean).join(" · ")}</span></div>`
    );

    const flagOf = (l: any): [string, string] => {
      const code = String(l.flag ?? "").toUpperCase();
      const v = l.value_num === null ? null : Number(l.value_num);
      const high = code.startsWith("H") || (v !== null && l.ref_high !== null && v > Number(l.ref_high));
      const low = code.startsWith("L") || (v !== null && l.ref_low !== null && v < Number(l.ref_low));
      if (high) return ["High", "high"];
      if (low) return ["Low", "low"];
      if (code === "A") return ["Abnormal", "high"];
      if (code === "N" || (v !== null && (l.ref_low !== null || l.ref_high !== null))) return ["Normal", "normal"];
      return ["—", "normal"];
    };
    const flagRank = (l: any) => (flagOf(l)[1] === "normal" ? 1 : 0);
    const labRows = [...labs].sort((a: any, b: any) => flagRank(a) - flagRank(b)).slice(0, 12).map((l: any) => {
      const [flag, cls] = flagOf(l);
      return `<div class="lab-row"><span class="rowi-title">${e(l.name)}</span><span class="lab-val">${e(l.value_num !== null ? num(l.value_num) : l.value_text)} <span class="unit" style="font-size:12.5px">${e(l.unit)}</span></span><span><span class="flag ${cls}">${flag}</span></span><span class="rowi-meta" style="text-align:right">${[nice(l.at), e(originName(l.origin))].filter(Boolean).join(" · ")}</span></div>`;
    });

    const visitRows = encounters.slice(0, 4).map((v: any) =>
      rowItem(e([v.class_display ?? v.class_code, ...(v.type_text ?? [])].filter(Boolean).slice(0, 2).join(" · ") || "Visit"), [nice(v.period_start), e(v.service_provider_name ?? (v.location_names ?? []).join(", ")), e(sourceName(v.source))].filter(Boolean).join(" · "))
    );
    const docRow = (href: string | null, title: string, meta: string, kind = "PDF") =>
      `<div class="doc-row"><span class="doc-ic">${kind}</span><span style="display:flex;flex-direction:column;gap:2px;flex:1;min-width:0"><span style="font-size:14px;font-weight:500">${title}</span><span class="rowi-meta">${meta}</span></span>${href ? `<a href="${href}" target="_blank" aria-label="Download ${title}">↓</a>` : ""}</div>`;
    const docRows = [
      ...labPdfs.map((p: any) => docRow(`/labs/${p.id}/file`, e(p.filename), [p.collected_date ? nice(p.collected_date) : "", p.status === "needs_review" ? `<a href="/labs/${p.id}">needs review</a>` : "Lab report"].filter(Boolean).join(" · "))),
      ...documents.map((d: any) => docRow(d.error ? null : `/attachments/${d.id}`, e(d.title ?? d.resource_type), [nice(d.doc_date ?? d.fetched_at), d.error ? `not downloaded: ${e(d.error)}` : e(d.content_type ?? "")].filter(Boolean).join(" · "), /pdf/i.test(d.content_type ?? "") ? "PDF" : "DOC"))
    ];

    // Last 7 days from the most recent device.
    const byDevice = new Map<string, any[]>();
    for (const w of wearables as any[]) byDevice.set(w.source_provider, [...(byDevice.get(w.source_provider) ?? []), w]);
    const device = [...byDevice.entries()].sort((a, b) => String(b[1].map((w) => w.latest_day).sort().at(-1)).localeCompare(String(a[1].map((w) => w.latest_day).sort().at(-1))))[0];
    const pick = (rows: any[], m: string) => rows.find((w) => w.metric_type === m && w.avg7 !== null);
    const weekCard = device
      ? (() => {
          const [prov, rows] = device;
          const items = [
            ["Resting HR", pick(rows, "resting_heart_rate"), "bpm"],
            ["HRV", pick(rows, "heart_rate_variability_rmssd") ?? pick(rows, "heart_rate_variability_sdnn"), "ms"],
            ["Steps", pick(rows, "steps"), ""]
          ].filter(([, w]) => w) as Array<[string, any, string]>;
          if (!items.length) return "";
          return `<section class="card soft tight" style="display:flex;flex-direction:column;gap:12px"><span class="meta-line" style="font-size:14px">Last 7 days · ${e(prov.replace("_", " ").replace(/^./, (c: string) => c.toUpperCase()))}</span><div style="display:grid;grid-template-columns:repeat(${items.length},1fr);gap:8px">${items
            .map(([label, w, unit]) => `<div style="display:flex;flex-direction:column;gap:2px"><span style="font-size:20px;font-weight:500;letter-spacing:-0.03em" class="num">${label === "Steps" ? Math.round(Number(w.avg7)).toLocaleString("en-US") : num(w.avg7)}${unit ? ` <span class="unit" style="font-size:12px">${unit}</span>` : ""}</span><span class="rowi-meta">${label}</span></div>`)
            .join("")}</div></section>`;
        })()
      : "";

    const name = patient ? [Array.isArray(patient.given_names) ? patient.given_names.join(" ") : patient.given_names, patient.family_name].filter(Boolean).join(" ") : "";
    const from = [
      ...hospitalsOnFile.map((h: any) => sourceName(h.source)),
      labPdfs.length ? `${labPdfs.length} lab report${labPdfs.length === 1 ? "" : "s"}` : "",
      ...devices.map((d) => d.replace("_", " ").replace(/^./, (c) => c.toUpperCase()))
    ].filter(Boolean);
    const today = new Date();

    const body = `
      <style>
        .lab-row { display: grid; grid-template-columns: minmax(0, 1.5fr) 140px 90px minmax(0, 1fr); align-items: center; gap: 12px; padding: 11px 0; border-top: .5px solid var(--line); }
        .lab-val { font-size: 18px; font-weight: 500; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
        .doc-row { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-top: .5px solid var(--line); }
        .doc-ic { width: 32px; height: 32px; border-radius: 50%; background: var(--card); display: grid; place-items: center; font-size: 10px; font-weight: 700; color: var(--muted); flex: none; }
        .doc-row a { font-size: 15px; color: var(--muted); }
        @media (max-width: 640px) { .lab-row { grid-template-columns: minmax(0, 1fr) auto; } .lab-row > :nth-child(4) { display: none; } }
      </style>
      <div class="page-head">
        <div>
          <span class="eyebrow">Health summary · ${nice(today.toISOString())}</span>
          <h1 style="font-size:54px;line-height:1">${name ? e(name) : "Your health record"}</h1>
          <p class="lede">${[patient?.birth_date ? `Born ${nice(patient.birth_date)}` : "", from.length ? `From ${e(from.join(", "))}` : "Nothing imported yet"].filter(Boolean).join(" · ")}</p>
        </div>
        <button class="action no-print" type="button" onclick="window.print()">Print for my doctor<span class="go">${icon("print")}</span></button>
      </div>
      <div class="grid-3">
        ${listCard("Conditions", conditions.length, conditionRows, emptyHospital)}
        ${listCard("Medications", medications.length, medRows, emptyHospital)}
        <div class="stack">
          ${listCard("Allergies", allergies.length, allergyRows, "None recorded")}
          ${weekCard}
        </div>
        <section class="card tight span-2"><div class="card-label"><span>Lab results · latest of each</span><a href="/labs" style="font-weight:500">All results</a></div>
          ${labRows.length ? labRows.join("") : `<div class="empty-line">Nothing yet — <a href="/hospitals">add your hospital</a> or <a href="/labs">upload a lab report</a></div>`}
        </section>
        <div class="stack">
          ${listCard("Recent visits", encounters.length, visitRows, emptyHospital, " ")}
          <section class="card soft tight"><div class="card-label"><span>Documents</span><span>${docRows.length || ""}</span></div>${docRows.length ? docRows.slice(0, 6).join("") : `<div class="empty-line">No documents yet</div>`}</section>
        </div>
      </div>
      <section class="card" style="margin-top:14px"><div class="card-label"><span>Wearables · daily values</span><a href="/data/wearables">All readings</a></div>
        ${table(
          ["Metric", "Device", "Latest", "7-day avg", "30-day avg"],
          (wearables as any[]).map((w) => [
            e(WEARABLE_METRICS[w.metric_type] ?? w.metric_type),
            e(w.source_provider),
            `${num(w.latest)} ${e(w.unit)} <span class="rowi-meta">${day(w.latest_day)}</span>`,
            num(w.avg7),
            num(w.avg30)
          ]),
          "No wearable data in the last 120 days."
        )}
      </section>
    `;
    return layout("AyuOS — Health record", body, "", "/record");
  } finally {
    await sql.close();
  }
}
