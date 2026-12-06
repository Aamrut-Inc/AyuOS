import type { LabDocument, LabResultRow } from "../load/lab-store";
import { DEFAULT_ACCEPT } from "../transform/lab-results";
import { escapeHtml, formatWhen, icon, layout } from "./pages";

const e = (value: unknown) => escapeHtml(value === null || value === undefined ? "" : String(value));

export const LAB_DROPZONE_SCRIPT = `
  const labZone = document.getElementById('lab-pdf-dropzone');
  const labInput = document.getElementById('lab-pdf-file-input');

  async function uploadLabPdfs(files) {
    const list = Array.from(files).filter((f) => f.name.toLowerCase().endsWith('.pdf'));
    if (!list.length) { labZone.textContent = 'Please choose PDF files.'; return; }
    labZone.textContent = 'Reading ' + list.length + ' PDF(s)... scanned pages take a few seconds each.';
    const formData = new FormData();
    list.forEach((f) => formData.append('file', f));
    try {
      const res = await fetch('/upload/lab-pdf', { method: 'POST', body: formData });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Upload failed');
      const docs = payload.documents;
      window.location.href = docs.length === 1 ? '/labs/' + docs[0].documentId : '/labs';
    } catch (err) {
      labZone.textContent = 'Upload failed: ' + err.message + ' (drop the files again to retry)';
    }
  }

  if (labZone && labInput) {
    labZone.addEventListener('click', () => labInput.click());
    labInput.addEventListener('change', () => { if (labInput.files.length) uploadLabPdfs(labInput.files); });
    ['dragenter', 'dragover'].forEach((evt) =>
      labZone.addEventListener(evt, (ev) => { ev.preventDefault(); labZone.classList.add('drag-over'); })
    );
    labZone.addEventListener('dragleave', (ev) => { ev.preventDefault(); labZone.classList.remove('drag-over'); });
    labZone.addEventListener('drop', (ev) => {
      ev.preventDefault();
      labZone.classList.remove('drag-over');
      if (ev.dataTransfer.files.length) uploadLabPdfs(ev.dataTransfer.files);
    });
  }
`;

export function labUploadCard(pendingReview: number, confirmedCount: number): string {
  const pill = pendingReview
    ? `<span class="pill warn">${pendingReview} to review</span>`
    : confirmedCount
      ? `<span class="pill ok">${confirmedCount} results</span>`
      : `<span class="pill off">Optional</span>`;
  return `
    <div class="card" id="labs">
      <div class="card-head"><div class="icon">${icon("labs")}</div><h3>Lab reports</h3>${pill}</div>
      <p class="meta">Drop PDFs from any lab. They're read on this Mac (even scanned ones) — nothing is uploaded anywhere.</p>
      <div class="dropzone" id="lab-pdf-dropzone">Drop lab report PDFs here, or click to choose</div>
      <input type="file" id="lab-pdf-file-input" accept=".pdf,application/pdf" multiple style="display:none;">
      <div class="card-actions">
        ${pendingReview ? `<a class="btn" href="/labs">Review results</a>` : `<a class="btn secondary" href="/labs">View lab results</a>`}
      </div>
    </div>
  `;
}

function valueCell(r: LabResultRow): string {
  if (r.value_num !== null) return `${r.comparator ?? ""}${r.value_num}`;
  return r.value_text ?? "";
}

function flagPill(flag: string | null): string {
  if (!flag) return `<span class="flag normal">Normal</span>`;
  return flag === "H" ? `<span class="flag high">High</span>` : flag === "L" ? `<span class="flag low">Low</span>` : `<span class="flag high">Abnormal</span>`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function nice(date: string | null): string {
  if (!date) return "date unknown";
  const d = new Date(date.slice(0, 10) + "T00:00:00Z");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

const LAB_STYLE = `
  .lab-row { display: grid; grid-template-columns: minmax(0, 1.4fr) 150px 96px minmax(0, 1fr); align-items: center; gap: 12px; padding: 11px 0; border-top: .5px solid var(--line); }
  .lab-val { font-size: 18px; font-weight: 500; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
  .doc-line { display: flex; align-items: center; gap: 12px; padding: 12px 0; border-top: .5px solid var(--line); }
  .doc-line .t { font-size: 15px; font-weight: 500; }
  @media (max-width: 640px) { .lab-row { grid-template-columns: minmax(0, 1fr) auto; } .lab-row > :nth-child(4) { display: none; } }

  .review { display: grid; grid-template-columns: minmax(0, .85fr) minmax(0, 1.15fr); gap: 14px; align-items: start; }
  .pdf-pane { background: var(--card-soft); border-radius: 28px; padding: 14px; display: flex; flex-direction: column; gap: 10px; position: sticky; top: 12px; }
  .pdf-tabs { display: flex; justify-content: space-between; align-items: center; font-size: 13px; padding: 4px 8px; color: var(--ink-2); gap: 8px; }
  .pdf-tabs button { border: 0; background: none; font: inherit; color: var(--muted); cursor: pointer; padding: 4px 10px; border-radius: 999px; }
  .pdf-tabs button[aria-selected="true"] { background: var(--card); color: var(--ink); }
  .pdf-page { background: var(--card); border-radius: 16px; padding: 18px 12px; box-shadow: 0 1px 3px rgba(30, 35, 60, .06); font: 11px/1.5 ui-monospace, "SF Mono", Menlo, monospace; max-height: 68vh; overflow: auto; }
  .pdf-page .pg { color: var(--faint); padding: 8px 8px 2px; }
  .pdf-line { white-space: pre-wrap; padding: 1px 8px; border-radius: 5px; color: var(--ink-2); min-height: 16px; }
  .pdf-line.sel { background: oklch(0.9 0.07 272); color: var(--ink); font-weight: 600; }
  @media (prefers-color-scheme: dark) { .pdf-line.sel { background: var(--brand-soft); } }
  .pdf-frame { width: 100%; height: 68vh; border: 0; border-radius: 16px; background: var(--card); }
  .rows-card { background: var(--card); border-radius: 28px; padding: 10px 10px 6px; }
  .rv-head, .rv-row { display: grid; grid-template-columns: 28px minmax(0, 1fr) 160px 116px 92px; gap: 12px; align-items: center; padding: 8px 14px; }
  .rv-head { font-size: 12px; color: var(--muted); }
  .rv-row { padding: 11px 14px; border-radius: 18px; cursor: pointer; }
  .rv-row.sel { background: color-mix(in oklch, var(--brand-soft) 70%, transparent); }
  .rv-row.rejected { opacity: .55; }
  .rv-row input[type=text], .rv-row select { border: 1px solid transparent; background: transparent; padding: 4px 6px; border-radius: 8px; width: 100%; min-width: 0; }
  .rv-row input[type=text]:hover, .rv-row select:hover { border-color: var(--line); }
  .rv-row input[type=text]:focus, .rv-row select:focus { background: var(--card); border-color: var(--brand); outline: none; }
  .rv-name { font-size: 15px; font-weight: 500; }
  .rv-val { font-size: 17px; font-weight: 500; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
  .rv-unit { font-size: 12px; color: var(--muted); }
  .rv-from { font-size: 11.5px; color: var(--faint); padding-left: 6px; }
  .rv-low { font-size: 12px; color: var(--warn-ink); font-weight: 500; padding-left: 6px; }
  .rv-row.low .rv-val { color: var(--warn-ink); }
  .rv-flag { appearance: none; -webkit-appearance: none; text-align: center; font-size: 12px !important; font-weight: 500; border-radius: 999px !important; padding: 4px 10px !important; background: var(--chip) !important; color: var(--muted); }
  .rv-flag.high { background: var(--warn-bg) !important; color: var(--warn-ink); }
  .rv-flag.low { background: var(--bad-bg) !important; color: var(--bad-ink); }
  .keep { appearance: none; -webkit-appearance: none; width: 24px; height: 24px; border-radius: 50%; border: 1.5px solid var(--ring); margin: 0; cursor: pointer; display: grid; place-items: center; }
  .keep:checked { border-color: var(--brand); background: var(--brand) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 12.5l4 4 8-9'/%3E%3C/svg%3E") center / 14px no-repeat; }
  .rv-foot { display: flex; justify-content: space-between; align-items: center; padding: 12px 14px 8px; font-size: 13px; color: var(--muted); }
  .date-pill { display: inline-flex; align-items: center; gap: 8px; padding: 6px 8px 6px 18px; border-radius: 999px; background: var(--card-soft); font-size: 14px; color: var(--ink); }
  .date-pill input { border: 0; background: transparent; padding: 4px 6px; font-weight: 600; }
  @media (max-width: 900px) { .review { grid-template-columns: minmax(0, 1fr); } .pdf-pane { position: static; } .rv-head, .rv-row { grid-template-columns: 28px minmax(0, 1fr) 120px; } .rv-head > :nth-child(n+4), .rv-row > :nth-child(n+4) { display: none; } }
`;

export function labsPage(
  documents: Array<LabDocument & { confirmed: number; pending: number }>,
  confirmed: LabResultRow[]
): string {
  // Group confirmed results by test so history reads across.
  const byAnalyte = new Map<string, LabResultRow[]>();
  for (const r of confirmed) {
    const key = r.analyte_key ?? r.analyte_name.toLowerCase();
    byAnalyte.set(key, [...(byAnalyte.get(key) ?? []), r]);
  }
  const groups = [...byAnalyte.values()].sort((a, b) => (a[0].flag ? 0 : 1) - (b[0].flag ? 0 : 1));
  const resultRows = groups
    .map((history) => {
      const latest = history[0];
      const previous = history.slice(1, 3).map((h) => `${e(valueCell(h))} on ${nice(h.collected_date)}`).join(", ");
      return `<div class="lab-row">
        <span style="display:flex;flex-direction:column;gap:2px"><span class="rowi-title">${e(latest.analyte_name)}</span>${latest.ref_text ? `<span class="rowi-meta">Range ${e(latest.ref_text)}</span>` : ""}</span>
        <span class="lab-val">${e(valueCell(latest))} <span class="unit" style="font-size:12.5px">${e(latest.unit ?? "")}</span></span>
        <span>${flagPill(latest.flag)}</span>
        <span class="rowi-meta" style="text-align:right">${nice(latest.collected_date)}${previous ? ` · before: ${previous}` : ""}</span>
      </div>`;
    })
    .join("");

  const docRows = documents
    .map((d) => {
      const status =
        d.status === "needs_review"
          ? `<a class="action light" href="/labs/${d.id}">Review ${d.pending}<span class="go">→</span></a>`
          : d.status === "failed"
            ? `<span class="flag low">Failed</span>`
            : `<span class="flag in">Confirmed</span> <a href="/labs/${d.id}" style="font-size:13px;margin-left:6px">edit</a>`;
      return `<div class="doc-line">
        <span class="icon">${icon("doc")}</span>
        <span style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px">
          <a class="t" href="/labs/${d.id}/file" target="_blank" style="color:var(--ink)">${e(d.filename)}</a>
          <span class="rowi-meta">Collected ${nice(d.collected_date)} · ${d.confirmed} confirmed · read via ${e(d.extraction_method ?? "?")} · uploaded ${formatWhen(d.uploaded_at)}${d.status === "failed" && d.error ? ` · ${e(d.error)}` : ""}</span>
        </span>
        <span style="display:flex;align-items:center">${status}</span>
      </div>`;
    })
    .join("");
  const pending = documents.reduce((n, d) => n + (d.status === "needs_review" ? d.pending : 0), 0);

  const body = `
    <style>${LAB_STYLE}</style>
    <div class="page-head">
      <div><span class="eyebrow">${documents.length} report${documents.length === 1 ? "" : "s"} uploaded${pending ? ` · ${pending} result${pending === 1 ? "" : "s"} to review` : ""}</span><h1>Lab results</h1>
      <p class="lede">Results from your lab reports, after you've checked them. Nothing counts until you confirm it.</p></div>
    </div>
    <div class="grid-3">
      <section class="card tight span-2"><div class="card-label"><span>Confirmed results · latest of each</span><span>${groups.length || ""}</span></div>
        ${resultRows || `<div class="empty-line">No confirmed results yet — upload a report and check what we read.</div>`}
      </section>
      <div class="stack">
        ${labUploadCard(0, 0)}
        <section class="card tight"><div class="card-label"><span>Uploaded reports</span><span>${documents.length || ""}</span></div>
          ${docRows || `<div class="empty-line">No reports uploaded yet.</div>`}
        </section>
      </div>
    </div>
  `;
  return layout("AyuOS — Lab results", body, LAB_DROPZONE_SCRIPT, "/labs");
}

const REVIEW_SCRIPT = `
(() => {
  const rows = [...document.querySelectorAll('.rv-row')];
  const lines = [...document.querySelectorAll('.pdf-line')];
  const count = document.getElementById('keep-n'), kept = document.getElementById('kept-n');
  function select(row) {
    rows.forEach((r) => r.classList.toggle('sel', r === row));
    lines.forEach((l) => l.classList.toggle('sel', l.dataset.row === row.dataset.row));
    const line = lines.find((l) => l.dataset.row === row.dataset.row);
    if (line) line.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function recount() {
    const n = document.querySelectorAll('.keep:checked').length;
    count.textContent = n; kept.textContent = n;
  }
  rows.forEach((r) => {
    r.addEventListener('click', () => select(r));
    r.addEventListener('focusin', () => select(r));
  });
  document.querySelectorAll('.keep').forEach((k) => k.addEventListener('change', recount));
  document.querySelectorAll('.rv-flag').forEach((f) => f.addEventListener('change', () => {
    f.className = 'rv-flag ' + (f.value === 'H' || f.value === 'A' ? 'high' : f.value === 'L' ? 'low' : '');
  }));
  lines.forEach((l) => l.addEventListener('click', () => { const r = rows.find((x) => x.dataset.row === l.dataset.row); if (r) { select(r); r.scrollIntoView({ block: 'nearest' }); } }));
  // Tabs: the lines we read, or the original PDF.
  const tabs = [...document.querySelectorAll('.pdf-tabs [role=tab]')];
  tabs.forEach((t) => t.addEventListener('click', () => {
    tabs.forEach((x) => x.setAttribute('aria-selected', String(x === t)));
    document.getElementById('pane-lines').hidden = t.dataset.pane !== 'lines';
    const frame = document.getElementById('pane-pdf');
    frame.hidden = t.dataset.pane !== 'pdf';
    if (!frame.hidden && !frame.src) frame.src = frame.dataset.src;
  }));
  if (rows[0]) select(rows[0]);
  recount();
})();
`;

export function labReviewPage(doc: LabDocument, results: LabResultRow[]): string {
  const ocr = doc.extraction_method !== null && doc.extraction_method !== "text";
  const rows = results
    .map((r) => {
      const checked = r.status === "confirmed" || (r.status === "pending" && r.confidence >= DEFAULT_ACCEPT);
      const low = r.confidence < DEFAULT_ACCEPT;
      const value = r.value_num !== null ? `${r.comparator ?? ""}${r.value_num}` : (r.value_text ?? "");
      const flagOptions = [["", "Normal"], ["H", "High"], ["L", "Low"], ["A", "Abnormal"]]
        .map(([f, label]) => `<option value="${f}"${(r.flag ?? "") === f ? " selected" : ""}>${label}</option>`)
        .join("");
      const flagClass = r.flag === "H" || r.flag === "A" ? "high" : r.flag === "L" ? "low" : "";
      return `<div class="rv-row${low ? " low" : ""}${r.status === "rejected" ? " rejected" : ""}" data-row="${r.id}">
        <input class="keep" type="checkbox" name="accept_${r.id}"${checked ? " checked" : ""} aria-label="Keep ${e(r.analyte_name)}">
        <div style="display:flex;flex-direction:column;gap:2px;min-width:0">
          <input type="text" class="rv-name" name="name_${r.id}" value="${e(r.analyte_name)}" aria-label="Test name">
          <span class="rv-from">Read from page ${r.page}, line ${r.row_index + 1}${r.loinc_code ? ` · LOINC ${e(r.loinc_code)} (suggested)` : ""}</span>
          ${low ? `<span class="rv-low">Low confidence — check against the PDF</span>` : ""}
        </div>
        <div style="display:flex;align-items:baseline;gap:2px">
          <input type="text" class="rv-val" name="value_${r.id}" value="${e(value)}" aria-label="Value" style="width:72px">
          <input type="text" class="rv-unit" name="unit_${r.id}" value="${e(r.unit ?? "")}" aria-label="Unit" style="width:70px">
        </div>
        <input type="text" name="ref_${r.id}" value="${e(r.ref_text ?? "")}" aria-label="Reference range" style="font-size:13px;color:var(--ink-2)">
        <select name="flag_${r.id}" class="rv-flag ${flagClass}" aria-label="Flag">${flagOptions}</select>
      </div>`;
    })
    .join("");

  // The lines each value was read from, page by page.
  const pages = new Map<number, LabResultRow[]>();
  for (const r of results) pages.set(r.page, [...(pages.get(r.page) ?? []), r]);
  const lines = [...pages.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([page, rs]) => `<div class="pg">Page ${page}</div>${rs.sort((a, b) => a.row_index - b.row_index).map((r) => `<div class="pdf-line" data-row="${r.id}">${e(r.source_text)}</div>`).join("")}`)
    .join("");
  const keepCount = results.filter((r) => r.status === "confirmed" || (r.status === "pending" && r.confidence >= DEFAULT_ACCEPT)).length;

  const body = `
    <style>${LAB_STYLE}</style>
    <div class="page-head">
      <div>
        <span class="eyebrow">${e(doc.filename)} · uploaded ${formatWhen(doc.uploaded_at)}</span>
        <h1>Check what we read</h1>
        <p class="lede">Nothing counts until you confirm it. Ticked rows are saved as your results; unticked rows are discarded.</p>
      </div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <label class="date-pill">Collected <input type="date" name="collected_date" form="review" value="${e(doc.collected_date ?? "")}" aria-label="Collection date (detected automatically)"></label>
        <button class="action" type="submit" form="review"${rows ? "" : " disabled"}><span>Save <span id="keep-n">${keepCount}</span> results</span><span class="go">✓</span></button>
      </div>
    </div>
    ${ocr ? `<div class="alert-pill" role="alert" style="margin-bottom:14px"><span class="dot warn"></span><div class="what"><span class="t">This report was scanned, so we read it by text recognition</span><span class="s">Check every value against the PDF.</span></div></div>` : ""}
    ${doc.status === "failed" ? `<div class="alert bad">Reading failed: ${e(doc.error)}</div>` : ""}
    <div class="review">
      <div class="pdf-pane">
        <div class="pdf-tabs" role="tablist">
          <span><button type="button" role="tab" aria-selected="true" data-pane="lines">Lines we read</button><button type="button" role="tab" aria-selected="false" data-pane="pdf">Original PDF</button></span>
          <span>${doc.page_count ?? "?"} page${doc.page_count === 1 ? "" : "s"} · <a href="/labs/${doc.id}/file" target="_blank">Open in a new window</a></span>
        </div>
        <div class="pdf-page" id="pane-lines">${lines || `<div class="pdf-line">No lines were recognised.</div>`}</div>
        <iframe class="pdf-frame" id="pane-pdf" data-src="/labs/${doc.id}/file" title="Original PDF" hidden></iframe>
      </div>
      <form method="post" action="/labs/${doc.id}/review" id="review" class="rows-card">
        ${
          rows
            ? `<div class="rv-head"><span>Keep</span><span>Test</span><span>Value</span><span>Range</span><span>Flag</span></div>${rows}`
            : `<p class="meta" style="padding:14px">No results were recognized in this PDF. If it is a lab report, the format may not be supported yet.</p>`
        }
        <div class="rv-foot"><span>${results.length} found · <span id="kept-n">${keepCount}</span> kept</span><button class="textbtn" type="submit" form="reparse" title="Keeps rows you already reviewed">Read again</button></div>
      </form>
    </div>
    <form method="post" action="/labs/${doc.id}/reparse" id="reparse" hidden></form>
    <p class="meta" style="margin-top:14px"><a href="/labs">← All lab results</a></p>
  `;
  return layout(`AyuOS — Review ${doc.filename}`, body, REVIEW_SCRIPT, "/labs");
}
