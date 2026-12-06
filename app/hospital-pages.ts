import type { EhrConnection } from "../load/ehr-connections";
import { escapeHtml, formatWhen, icon, layout, messagePage } from "./pages";
import directory from "../extract/ehr/epic-endpoints.json";
import { EPIC_SANDBOX_BASE_URL } from "../extract/ehr/config";

const e = (value: unknown) => escapeHtml(value === null || value === undefined ? "" : String(value));

export interface DirectoryHospital {
  name: string;
  url: string;
  sandbox?: boolean;
}

export const EPIC_SANDBOX: DirectoryHospital = {
  name: "Epic sandbox (test patients, not a real hospital)",
  url: EPIC_SANDBOX_BASE_URL,
  sandbox: true
};

export function directoryHospitals(): DirectoryHospital[] {
  return [EPIC_SANDBOX, ...(directory.hospitals as DirectoryHospital[])];
}

export function findDirectoryHospital(url: string): DirectoryHospital | null {
  const normalized = url.replace(/\/+$/, "");
  return directoryHospitals().find((h) => h.url === normalized) ?? null;
}

// Sources card: one line per connected health system, each with its own
// sync button, plus "Add a hospital".
export function hospitalsCard(connections: EhrConnection[], showAddButton = true): string {
  const failed = connections.some((c) => c.lastImportStatus === "failed");
  const downloaded = connections.filter((c) => c.lastImportAt).length;
  const pill =
    connections.length === 0
      ? `<span class="pill off">Not connected</span>`
      : failed
        ? `<span class="pill warn">Needs attention</span>`
        : downloaded === 0
          ? `<span class="pill off">Not downloaded yet</span>`
          : `<span class="pill ok">${downloaded} connected</span>`;

  const rows = connections
    .map((c) => {
      const running = c.lastImportStatus === "running";
      const status = running
        ? `<span class="spinner" style="width:11px;height:11px;vertical-align:-1px"></span> downloading now…`
        : c.lastImportAt
          ? `downloaded ${formatWhen(c.lastImportAt)}`
          : "not downloaded yet";
      return `
        <div class="row" style="padding: 12px 0; border-top: .5px solid var(--line); gap: 12px;">
          <span style="min-width: 0; display: flex; flex-direction: column; gap: 3px;">
            <span class="rowi-title">${e(c.displayName)}</span>
            <span class="rowi-meta">${status}${c.lastImportStatus === "failed" ? ` · <span class="failing">last download failed</span>` : ""}</span>
          </span>
          <a class="action light" href="/connect/ehr?hospital=${encodeURIComponent(c.slug)}">${c.lastImportAt ? "Sync" : "Connect"}<span class="go">${c.lastImportAt ? icon("sync") : "→"}</span></a>
        </div>`;
    })
    .join("");

  return `
    <div class="card">
      <div class="card-head"><div class="icon">${icon("hospital")}</div><h3>Hospital records</h3>${pill}</div>
      ${
        rows ||
        `<p class="meta">Log in with your hospital's MyChart account to download your full record. Most large US health systems use Epic.</p>`
      }
      ${connections.length ? `<p class="meta" style="margin-top: 8px;">Press <strong>Sync</strong> after a visit to pick up new results.</p>` : ""}
      ${showAddButton || downloaded ? `<div class="card-actions">${
        showAddButton ? `<a class="btn${connections.length ? " secondary" : ""}" href="/hospitals">+ Add a hospital</a> ` : ""
      }${downloaded ? `<a class="btn secondary" href="/data/ehr">View raw records</a>` : ""}</div>` : ""}
      ${
        // The status line is fixed when the page is drawn: reload while a
        // download runs so "downloading now…" turns into the result.
        connections.some((c) => c.lastImportStatus === "running") ? `<script>setTimeout(() => location.reload(), 5000)</script>` : ""
      }
    </div>
  `;
}

const PICKER_SCRIPT = `
  const input = document.getElementById('hospital-search');
  const items = Array.from(document.querySelectorAll('#hospital-list li'));
  const empty = document.getElementById('hospital-empty');
  const count = document.getElementById('hospital-count');
  function filter() {
    const words = input.value.toLowerCase().split(/\\s+/).filter(Boolean);
    let shown = 0;
    for (const li of items) {
      const text = li.dataset.name;
      const match = words.every((w) => text.includes(w));
      li.style.display = match && (words.length > 0 || li.dataset.featured) ? '' : 'none';
      if (li.style.display === '') shown++;
    }
    empty.style.display = shown ? 'none' : '';
    count.textContent = words.length ? shown + (shown === 1 ? ' match' : ' matches') : '';
  }
  input.addEventListener('input', filter);
  filter();
  input.focus();
`;

const HOSPITAL_STYLE = `
  .search-pill { display: flex; align-items: center; gap: 12px; padding: 6px 8px 6px 22px; border-radius: 999px; background: var(--card); box-shadow: var(--sh-composer, var(--sh-card)); }
  .search-pill svg { width: 18px; height: 18px; color: var(--muted); flex: none; }
  .search-pill input { flex: 1; border: 0; background: none; padding: 12px 0; font-size: 16px; min-width: 0; }
  .search-pill input:focus { outline: none; }
  #hospital-list { list-style: none; padding: 0; margin: 6px 0 0; }
  #hospital-list li form { margin: 0; display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 0; border-top: .5px solid var(--line); }
  #hospital-list li:first-child form { border-top: 0; }
  #hospital-list .name { font-size: 15px; font-weight: 500; display: flex; align-items: center; gap: 12px; min-width: 0; }
  #hospital-list .name .icon { width: 36px; height: 36px; }
`;

export function hospitalPickerPage(connections: EhrConnection[]): string {
  const connectedUrls = new Set(connections.map((c) => c.fhirBaseUrl));
  const items = directoryHospitals()
    .map((h) => {
      const connected = connectedUrls.has(h.url);
      return `<li data-name="${e(h.name.toLowerCase())}"${h.sandbox ? ' data-featured="1"' : ""} style="display:none;">
        <form method="post" action="/hospitals/add">
          <input type="hidden" name="url" value="${e(h.url)}">
          <span class="name"><span class="icon">${icon("hospital")}</span><span>${e(h.name)}</span></span>
          ${connected ? `<span class="pill ok">Connected</span>` : `<button class="action light" type="submit">Connect<span class="go">→</span></button>`}
        </form>
      </li>`;
    })
    .join("");

  const body = `
    <style>${HOSPITAL_STYLE}</style>
    <div class="page-head">
      <div><span class="eyebrow">Sources · Hospital records</span><h1>Hospitals</h1>
      <p class="lede">Connect the health systems whose MyChart you use. You log in on their own MyChart page, and AyuOS downloads your records straight to this Mac.</p></div>
    </div>
    <div class="grid-3">
      <div class="span-2 stack">
        <label class="search-pill"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><circle cx="9" cy="9" r="5.5"/><path d="M13 13l4 4"/></svg>
          <input id="hospital-search" type="search" placeholder="Search, e.g. Stanford, Mayo, UCSF…" aria-label="Search health systems"></label>
        <section class="card tight">
          <div class="card-label"><span>${directoryHospitals().length - 1} health systems that use Epic MyChart</span><span id="hospital-count"></span></div>
          <ul id="hospital-list">${items}</ul>
          <p id="hospital-empty" class="empty-line" style="display:none;">
            No match. Not every health system uses Epic — if yours isn't listed, AyuOS can't connect to it yet.
          </p>
        </section>
      </div>
      <div class="stack">
        ${connections.length ? hospitalsCard(connections, false) : ""}
        <div class="card soft">
          <div class="card-label"><span>How connecting works</span></div>
          <ol class="numbered">
            <li><span>Find your health system and click <strong>Connect</strong>.</span></li>
            <li><span>Log in on your hospital's own <strong>MyChart</strong> page and click <strong>Allow</strong>.</span></li>
            <li><span>Your record downloads to this Mac. Press <strong>Sync</strong> after a visit for new results.</span></li>
          </ol>
        </div>
      </div>
    </div>
  `;
  return layout("AyuOS — Add a hospital", body, PICKER_SCRIPT, "/hospitals");
}

export function hospitalUnavailablePage(name: string, status: "unknown" | "rejected" | "unreachable"): string {
  const explanation =
    status === "unknown"
      ? `AyuOS hasn't been enabled at ${name} yet. Epic rolls apps out to each health system automatically, but not all at once — try again in a day or two.`
      : status === "rejected"
        ? `${name} recognized AyuOS but refused the request. Please send the AyuOS team a screenshot of this page.`
        : `AyuOS couldn't reach ${name}'s server. Many US hospitals only accept connections from inside the US, so this is expected from other countries — try again from a US network or VPN. Otherwise, check this Mac's internet connection and try again.`;
  const title = status === "unreachable" ? `Can't reach ${name}` : `Not available at ${name} yet`;
  return messagePage({
    eyebrow: "Sources · Hospital records",
    title,
    explanation,
    tone: status === "rejected" ? "bad" : "warn",
    actions: `<a class="action" href="/hospitals">Back to hospitals<span class="go">→</span></a><a class="quiet" href="/sources">Sources</a><a class="quiet" href="/help#hospital">Help</a>`,
    active: "/hospitals"
  });
}
