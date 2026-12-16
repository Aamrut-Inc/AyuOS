import { SQL } from "bun";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPostgresConfig } from "../../load/config";
import { dataDir } from "../../shared/data-dir";
import { escapeHtml, layout } from "../pages";
import { collectPacketData, forAi, niceDay } from "./bundle";
import { DOCTORS, type DoctorType } from "./ingredients";
import { htmlToPdf } from "./pdf";
import { renderPacket } from "./render";
import { writePacket } from "./writer";

// Doctor Packet pages:
//   GET  /packet               pick a doctor, add a reason; list of past packets
//   POST /packet/create        build one (data → flags → AI picks charts and writes → check → HTML → PDF)
//   GET  /packet/<id>          the packet in the app, with a PDF download
//   GET  /packet/<id>/view     the packet's own HTML (also what the PDF is made from)
//   GET  /packet/<id>/pdf      the PDF
// Packets are kept as files in <data dir>/packets/<id>/.

const e = (v: unknown) => escapeHtml(v === null || v === undefined ? "" : String(v));
const ID = /^[0-9]{8}-[0-9]{6}-[a-z_]+$/;

interface Meta {
  id: string;
  doctor: DoctorType;
  createdAt: string;
  reason: string;
  ai: { model: string; costUsd: number; attempts: number; numbersChecked: number; charts?: string[] }; // charts missing: older code-only test
  flags: number;
  pdf: boolean;
  pdfError: string | null;
}

const packetsDir = () => join(dataDir(), "packets");
const html = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });

function listPackets(): Meta[] {
  if (!existsSync(packetsDir())) return [];
  return readdirSync(packetsDir())
    .filter((d) => ID.test(d) && existsSync(join(packetsDir(), d, "meta.json")))
    .map((d) => JSON.parse(readFileSync(join(packetsDir(), d, "meta.json"), "utf8")) as Meta)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function formPage(error = ""): string {
  const options = Object.values(DOCTORS)
    .map((d) => `<label class="doc-opt${d.available ? "" : " off"}"><input type="radio" name="doctor" value="${d.id}"${d.available ? "" : " disabled"}${d.id === "cardiology" ? " checked" : ""}>
      <span><b>${e(d.doctor)}</b>${d.available ? "" : `<small>${e(d.unavailableReason)}</small>`}</span></label>`)
    .join("");
  const past = listPackets();
  const rows = past.length
    ? past.map((p) => `<tr><td><a href="/packet/${p.id}">${e(DOCTORS[p.doctor]?.visit ?? p.doctor)}</a></td><td>${e(niceDay(p.createdAt.slice(0, 10)))}</td>
        <td>${e(p.reason || "—")}</td><td>${p.ai.charts ? `AI, ${p.ai.charts.length} charts` : "Code only (older test)"}</td>
        <td>${p.pdf ? `<a href="/packet/${p.id}/pdf" target="_blank">PDF</a>` : "—"}</td></tr>`).join("")
    : `<tr><td colspan="5" class="meta">No packets yet.</td></tr>`;
  const body = `
    <style>
      .doc-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px; margin: 8px 0 16px; }
      .doc-opt { display: flex; gap: 10px; align-items: flex-start; padding: 12px 14px; border-radius: 14px; background: var(--card); box-shadow: var(--sh-card); cursor: pointer; }
      .doc-opt.off { opacity: .5; cursor: default; }
      .doc-opt small { display: block; color: var(--muted); font-size: 12px; font-weight: 400; }
      .packet-form textarea, .packet-form input[type=text] { width: 100%; font: inherit; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--card); color: var(--ink); }
      .packet-form textarea { min-height: 80px; }
      .packet-form label.field { display: block; margin: 12px 0 4px; font-weight: 500; }
      .busy { display: none; margin-top: 10px; color: var(--ink-2); }
      table.past { width: 100%; border-collapse: collapse; } table.past td, table.past th { text-align: left; padding: 8px 6px; border-top: .5px solid var(--line); }
    </style>
    <div class="page-head"><div>
      <span class="eyebrow">Test version · Cardiology only</span>
      <h1>Doctor packet</h1>
      <p class="lede">A short summary of your data to bring to a visit. Code collects the data and computes the flags; AI writes the key findings and questions, and every number it writes is checked against your data.</p>
    </div></div>
    ${error ? `<p class="warning">${e(error)}</p>` : ""}
    <form class="packet-form card" method="post" action="/packet/create" onsubmit="document.querySelector('.busy').style.display='block';this.querySelector('button').disabled=true">
      <div class="card-label"><span>Which doctor are you seeing?</span></div>
      <div class="doc-grid">${options}</div>
      <label class="field" for="reason">Reason for the visit (optional)</label>
      <textarea id="reason" name="reason" maxlength="500" placeholder="e.g. Follow-up for palpitations; my resting heart rate seems higher lately."></textarea>
      <label class="field" for="name">Name to print on the packet (optional; never sent to the AI)</label>
      <input type="text" id="name" name="name" maxlength="80">
      <p style="margin-top:14px"><button class="action" type="submit">Create packet</button></p>
      <p class="busy">Creating your packet… this takes up to a minute.</p>
    </form>
    <h2>Past packets</h2>
    <section class="card"><table class="past"><tr><th>Visit</th><th>Created</th><th>Reason</th><th>Text</th><th></th></tr>${rows}</table></section>`;
  return layout("Doctor packet", body, "", "/packet");
}

function viewPage(meta: Meta): string {
  const body = `
    <div class="page-head"><div>
      <span class="eyebrow"><a href="/packet">Doctor packet</a> · ${e(niceDay(meta.createdAt.slice(0, 10)))}</span>
      <h1>${e(DOCTORS[meta.doctor]?.visit ?? meta.doctor)}</h1>
      <p class="lede">${meta.ai.charts
        ? `Measures, charts and text chosen and written by AI (${e(meta.ai.model)}); ${meta.ai.numbersChecked} numbers checked against your data.`
        : "An older test packet made without AI text."}</p>
    </div>
    ${meta.pdf ? `<a class="action" href="/packet/${meta.id}/pdf" target="_blank">Download PDF</a>` : `<span class="warning">PDF not available: ${e(meta.pdfError ?? "")}</span>`}
    </div>
    <iframe src="/packet/${meta.id}/view" style="width:100%;height:1400px;border:0;border-radius:14px;background:#fff;box-shadow:var(--sh-card)"></iframe>`;
  return layout("Doctor packet", body, "", "/packet");
}

async function createPacket(form: FormData): Promise<string> {
  const doctorId = String(form.get("doctor") ?? "") as DoctorType;
  const doctor = DOCTORS[doctorId];
  if (!doctor?.available) throw new Error("Pick an available doctor type.");
  const reason = String(form.get("reason") ?? "").trim().slice(0, 500);
  const name = String(form.get("name") ?? "").trim().slice(0, 80);

  const sql = new SQL(loadPostgresConfig().connectionString);
  let data;
  try {
    data = await collectPacketData(sql, doctor, reason);
  } finally {
    await sql.close();
  }
  if (data.summaries.every((s) => s.current.days === 0)) throw new Error("No wearable data in the last 90 days to build a packet from.");

  const bundle = forAi(data);
  // Days with data per measure in the last `span` days, for the chart check.
  const days = (measure: string, span: number) => {
    const from = new Date(Date.parse(`${data.current.to}T00:00:00Z`) - (span - 1) * 86_400_000).toISOString().slice(0, 10);
    return (data.series[measure] ?? []).filter((v) => v.day >= from).length;
  };
  // Throws (and no packet is made) if the AI fails or fails the check twice.
  const writing = await writePacket(bundle, days);
  const createdAt = new Date();
  const id = `${createdAt.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")}-${doctor.id}`;
  const dir = join(packetsDir(), id);
  mkdirSync(dir, { recursive: true });
  const htmlPath = join(dir, "packet.html");
  writeFileSync(htmlPath, renderPacket({ data, writing, name, createdAt }));
  writeFileSync(join(dir, "bundle.json"), JSON.stringify({ bundle, writing }, null, 1));

  let pdfError: string | null = null;
  try {
    await htmlToPdf(htmlPath, join(dir, "packet.pdf"));
  } catch (err) {
    pdfError = err instanceof Error ? err.message : String(err);
  }
  const meta: Meta = {
    id, doctor: doctor.id, createdAt: createdAt.toISOString(), reason,
    ai: {
      model: writing.model, costUsd: writing.costUsd, attempts: writing.attempts,
      numbersChecked: writing.check.numbersChecked, charts: writing.text.charts.map((c) => c.title)
    },
    flags: data.flags.length, pdf: pdfError === null, pdfError
  };
  writeFileSync(join(dir, "meta.json"), JSON.stringify(meta, null, 1));
  return id;
}

export async function handlePacketRequest(req: Request, url: URL): Promise<Response | null> {
  if (url.pathname === "/packet" && req.method === "GET") return html(formPage());
  if (url.pathname === "/packet/create" && req.method === "POST") {
    try {
      const id = await createPacket(await req.formData());
      return new Response(null, { status: 303, headers: { location: `/packet/${id}` } });
    } catch (err) {
      return html(formPage(err instanceof Error ? err.message : String(err)), 400);
    }
  }
  const m = url.pathname.match(/^\/packet\/([^/]+)(\/view|\/pdf)?$/);
  if (!m || !ID.test(m[1])) return null;
  const dir = join(packetsDir(), m[1]);
  if (!existsSync(join(dir, "meta.json"))) return new Response("Not found", { status: 404 });
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as Meta;
  if (m[2] === "/view") return html(readFileSync(join(dir, "packet.html"), "utf8"));
  if (m[2] === "/pdf") {
    if (!meta.pdf) return new Response("No PDF for this packet", { status: 404 });
    const file = `AyuOS doctor packet - ${DOCTORS[meta.doctor]?.visit ?? meta.doctor} - ${meta.createdAt.slice(0, 10)}.pdf`;
    return new Response(Bun.file(join(dir, "packet.pdf")), {
      headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${file}"` }
    });
  }
  return html(viewPage(meta));
}
