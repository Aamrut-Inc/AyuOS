import type { WearableConnection } from "../load/wearable-connections";
import { DEXCOM_REGIONS, type DexcomRegion, type WearableProvider } from "../extract/wearables/providers";
import type { SyncRunSummary } from "../load/sync-runs";
import { DISK_CRITICAL_BYTES, DISK_WARN_BYTES } from "../shared/disk";
import { systemTimeZone } from "../agent/context/timezone";
import { renderToday, type AttentionItem, type SourceCircle, type TodayData } from "./today";

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// One stylesheet for every page (design direction 4). Colours are tokens:
// oklch values with the hex they approximate in comments. Dark mode is a
// single override block of the same tokens.
const STYLE = `
  :root {
    --ink: oklch(0.2 0.012 260);          /* #1c1e26 */
    --ink-2: oklch(0.35 0.012 260);       /* #42454f */
    --muted: oklch(0.55 0.01 260);        /* #7a7c84 */
    --faint: oklch(0.6 0.01 260);         /* #87898f */
    --line: oklch(0.92 0.005 260);        /* #e6e7ea */
    --chip: oklch(0.96 0.005 260);        /* #f3f4f6 */
    --ring: oklch(0.82 0.01 260);         /* #cfd1d6 */
    --card: #ffffff;
    --card-soft: rgba(255, 255, 255, .7);
    --card-ghost: rgba(255, 255, 255, .45);
    --sky: oklch(0.9 0.035 235);          /* #cfe3f2 */
    --mist: oklch(0.94 0.025 200);        /* #e1f0f0 */
    --cream: oklch(0.96 0.035 95);        /* #f5efd9 */
    --cream-ink: oklch(0.5 0.015 90);
    --brand: oklch(0.55 0.18 272);        /* #6466e0 */
    --brand-ink: oklch(0.42 0.14 272);
    --brand-soft: oklch(0.95 0.02 272);   /* #eceefa */
    --brand-mid: oklch(0.86 0.06 272);
    --grad-a: oklch(0.62 0.15 255);       /* #5b8fe0 */
    --grad-b: oklch(0.7 0.15 300);        /* #b48be6 */
    --grad: linear-gradient(90deg, var(--grad-a), var(--grad-b));
    --warn: oklch(0.78 0.15 75);          /* #e9b43f */
    --warn-bg: oklch(0.95 0.05 80);       /* #f8ecd0 */
    --warn-ink: oklch(0.45 0.1 65);       /* #7a5512 */
    --bad: oklch(0.62 0.2 25);            /* #e2483f */
    --bad-bg: oklch(0.95 0.04 30);        /* #fbe6e1 */
    --bad-ink: oklch(0.48 0.15 30);       /* #a33a26 */
    --g-vhigh: oklch(0.72 0.13 60);       /* #e2964a */
    --g-high: oklch(0.86 0.1 80);         /* #f1cf86 */
    --g-above: oklch(0.74 0.15 65);       /* #e8a03c, line above 180 */
    --g-low-a: oklch(0.65 0.17 30); --g-low-b: oklch(0.88 0.06 30);
    --g-vlow-a: oklch(0.45 0.17 25); --g-vlow-b: oklch(0.75 0.1 25);
    --hatch-above: repeating-linear-gradient(135deg, oklch(0.86 0.09 70) 0 2px, oklch(0.95 0.04 80) 2px 7px);
    --hatch-low: repeating-linear-gradient(135deg, var(--g-low-a) 0 2px, var(--g-low-b) 2px 4px);
    --hatch-vlow: repeating-linear-gradient(135deg, var(--g-vlow-a) 0 2px, var(--g-vlow-b) 2px 4px);
    --sh-card: 0 1px 2px rgba(30, 35, 60, .04);
    --sh-circle: 0 2px 10px rgba(30, 35, 60, .08);
    --sh-composer: 0 8px 30px rgba(30, 35, 60, .08);
    --bg-grad: linear-gradient(180deg, var(--sky) 0%, var(--mist) 45%, var(--cream) 100%);
    --on-ink: #ffffff;

    /* Older names still used by some pages. */
    --text: var(--ink); --bg: transparent; --ok: var(--brand); --ok-soft: var(--brand-soft);
    --warn-soft: var(--warn-bg); --bad-soft: var(--bad-bg); --off: var(--muted); --off-soft: var(--chip);
    --brand-dark: var(--brand-ink); --shadow: var(--sh-card);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --ink: oklch(0.95 0.005 260); --ink-2: oklch(0.82 0.008 260); --muted: oklch(0.68 0.01 260); --faint: oklch(0.6 0.01 260);
      --line: oklch(0.32 0.01 260); --chip: oklch(0.3 0.01 260); --ring: oklch(0.45 0.01 260);
      --card: oklch(0.24 0.012 260); --card-soft: oklch(0.24 0.012 260 / .7); --card-ghost: oklch(0.24 0.012 260 / .4);
      --sky: oklch(0.2 0.03 250); --mist: oklch(0.18 0.02 230); --cream: oklch(0.17 0.015 260); --cream-ink: oklch(0.62 0.01 260);
      --brand: oklch(0.7 0.15 272); --brand-ink: oklch(0.82 0.1 272); --brand-soft: oklch(0.32 0.06 272); --brand-mid: oklch(0.45 0.08 272);
      --warn-bg: oklch(0.33 0.06 75); --warn-ink: oklch(0.88 0.1 80); --bad-bg: oklch(0.32 0.07 28); --bad-ink: oklch(0.85 0.09 28);
      --hatch-above: repeating-linear-gradient(135deg, oklch(0.6 0.1 70) 0 2px, oklch(0.32 0.04 75) 2px 7px);
      --sh-card: none; --sh-circle: none; --sh-composer: 0 8px 30px rgba(0, 0, 0, .35);
      --on-ink: oklch(0.2 0.012 260);
    }
  }

  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html { min-height: 100%; background: var(--bg-grad) fixed; }
  body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; color: var(--ink);
    font: 15px/1.55 -apple-system, "SF Pro Text", "SF Pro Display", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
  a { color: var(--brand); text-decoration: none; }
  a:hover { color: var(--brand-ink); text-decoration: underline; }
  .num, td, .metric { font-variant-numeric: tabular-nums; }
  main { flex: 1; width: 100%; max-width: 1280px; margin: 0 auto; padding: 22px 28px 40px; animation: ayufade .3s ease; }
  @keyframes ayufade { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
  @keyframes ayuspin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { main { animation: none; } }

  /* Headings */
  h1 { margin: 0 0 6px; font-size: 50px; font-weight: 500; letter-spacing: -0.04em; line-height: 1.04; text-wrap: balance; }
  h2 { margin: 28px 0 12px; font-size: 20px; font-weight: 500; letter-spacing: -0.02em; }
  h3 { margin: 0; font-size: 18px; font-weight: 500; letter-spacing: -0.02em; }
  .eyebrow { display: block; font-size: 15px; color: var(--ink-2); margin-bottom: 10px; }
  .lede { margin: 0 0 22px; font-size: 15px; color: var(--ink-2); max-width: 760px; }
  .page-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 18px; padding: 6px 6px 0; margin-bottom: 22px; flex-wrap: wrap; }
  .page-head h1 { margin: 0; }
  .page-head .lede { margin: 10px 0 0; }

  /* App shell */
  .topbar { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 12px; padding: 18px 28px 8px; max-width: 1336px; width: 100%; margin: 0 auto; }
  .brand { display: flex; align-items: center; gap: 8px; color: var(--ink); justify-self: start; }
  .brand:hover { text-decoration: none; color: var(--ink); }
  .logo { width: 22px; height: 22px; border-radius: 50%; background: var(--ink); position: relative; flex: none; }
  .logo::after { content: ""; position: absolute; width: 7px; height: 7px; border-radius: 50%; background: var(--sky); top: 4px; right: 4px; }
  .brand-name { font-size: 17px; font-weight: 600; letter-spacing: -0.02em; }
  .nav { display: flex; gap: 2px; padding: 4px; border-radius: 999px; background: rgba(255, 255, 255, .55);
    box-shadow: inset 0 0 0 .5px rgba(255, 255, 255, .8); font-size: 13.5px; font-weight: 500; overflow-x: auto; scrollbar-width: none; }
  @media (prefers-color-scheme: dark) { .nav { background: oklch(0.26 0.012 260 / .7); box-shadow: inset 0 0 0 .5px oklch(1 0 0 / .08); } }
  .nav a { padding: 7px 16px; border-radius: 999px; color: var(--ink-2); white-space: nowrap; }
  .nav a:hover { text-decoration: none; color: var(--ink); background: rgba(255, 255, 255, .6); }
  .nav a.active { background: var(--ink); color: var(--on-ink); }
  .top-actions { display: flex; justify-content: flex-end; gap: 10px; }
  .circle-btn { width: 40px; height: 40px; border-radius: 50%; background: var(--card); display: grid; place-items: center; position: relative;
    border: 0; color: var(--ink); font-family: inherit; font-weight: 600; font-size: 14px; line-height: 1; cursor: pointer; box-shadow: 0 2px 8px rgba(30, 35, 60, .06); }
  .circle-btn:hover { text-decoration: none; color: var(--ink); }
  .circle-btn .dot { position: absolute; top: 2px; right: 2px; box-shadow: 0 0 0 2px var(--card); }
  .circle-btn svg { width: 18px; height: 18px; }
  footer { text-align: center; font-size: 12px; color: var(--cream-ink); padding: 10px 0 14px; }
  footer a { color: inherit; text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 40%, transparent); }

  /* Cards */
  .card { background: var(--card); border-radius: 28px; padding: 22px 24px; box-shadow: var(--sh-card); margin-bottom: 14px; min-width: 0; }
  .card.soft { background: var(--card-soft); box-shadow: none; }
  .card.ghost { background: var(--card-ghost); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .8); }
  .card.tight { padding: 20px 22px; border-radius: 24px; }
  .card-label { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; font-size: 14px; color: var(--muted); margin-bottom: 8px; }
  .card-title { font-size: 18px; font-weight: 500; letter-spacing: -0.02em; margin: 0; }
  .card-sub { font-size: 13px; color: var(--muted); margin: 3px 0 0; }
  .card-head { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }
  .card-head .pill { margin-left: auto; }
  .card-actions { margin-top: auto; padding-top: 14px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; }
  .grid > .card { margin-bottom: 0; display: flex; flex-direction: column; }
  .grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  .grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; align-items: start; }
  .grid-2 > .card, .grid-3 > .card { margin-bottom: 0; }
  .stack { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
  .stack > .card { margin-bottom: 0; }
  .span-2 { grid-column: span 2; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .icon { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; background: var(--chip); color: var(--ink); flex: none; }
  .icon svg { width: 20px; height: 20px; }
  .big-metric { font-size: 42px; font-weight: 500; letter-spacing: -0.035em; line-height: 1.05; font-variant-numeric: tabular-nums; }
  .card-metric { font-size: 28px; font-weight: 500; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; line-height: 1.15; }
  .unit { font-size: 15px; font-weight: 400; color: var(--muted); letter-spacing: 0; }
  .meta { color: var(--muted); font-size: 13px; margin: 4px 0 12px; }
  .meta-line { font-size: 12.5px; color: var(--muted); }

  /* List rows inside cards */
  .rows { display: flex; flex-direction: column; }
  .rowi { display: flex; flex-direction: column; gap: 3px; padding: 12px 0; border-top: .5px solid var(--line); }
  .rowi-title { font-size: 15px; font-weight: 500; letter-spacing: -0.01em; }
  .rowi-meta { font-size: 12.5px; color: var(--muted); }
  .empty-line { font-size: 13.5px; color: var(--muted); padding: 12px 0; border-top: .5px solid var(--line); }

  /* Buttons */
  .btn, a.button, button.button { display: inline-flex; align-items: center; gap: 8px; background: var(--ink); color: var(--on-ink); border: 0; border-radius: 999px;
    padding: 9px 18px; font-family: inherit; font-weight: 500; font-size: 14px; line-height: 1.3; cursor: pointer; text-decoration: none; white-space: nowrap; }
  .btn:hover, a.button:hover, button.button:hover { text-decoration: none; color: var(--on-ink); opacity: .88; }
  .btn.secondary { background: var(--card); color: var(--ink); box-shadow: inset 0 0 0 1px var(--line); }
  .btn.secondary:hover { color: var(--ink); background: var(--chip); }
  .btn.big { padding: 12px 22px; font-size: 15px; }
  .btn:disabled { opacity: .5; cursor: default; }
  .action { display: inline-flex; align-items: center; gap: 10px; padding: 5px 5px 5px 18px; border-radius: 999px; background: var(--card);
    color: var(--ink); font-family: inherit; font-weight: 500; font-size: 14px; line-height: 1.2; border: 0; cursor: pointer; box-shadow: var(--sh-card); white-space: nowrap; }
  .action:hover { text-decoration: none; color: var(--ink); }
  .action .go { width: 36px; height: 36px; border-radius: 50%; background: var(--ink); color: var(--on-ink); display: grid; place-items: center; font-size: 15px; flex: none; }
  .action .go svg { width: 16px; height: 16px; }
  .action.light { background: var(--chip); box-shadow: none; padding-left: 16px; }
  .action.light .go { width: 34px; height: 34px; }
  .black-pill { display: inline-flex; align-items: center; gap: 10px; padding: 5px 16px 5px 5px; border-radius: 999px; background: var(--ink); color: var(--on-ink);
    font-family: inherit; font-weight: 500; font-size: 14px; line-height: 1.2; border: 0; cursor: pointer; align-self: flex-start; }
  .black-pill:hover { text-decoration: none; color: var(--on-ink); }
  .black-pill .plus { width: 32px; height: 32px; border-radius: 50%; background: var(--card); color: var(--ink); display: grid; place-items: center; font-size: 18px; }
  .linklike { background: none; border: 0; padding: 0; margin-left: 8px; color: var(--brand); font: inherit; cursor: pointer; }
  .linklike:hover { text-decoration: underline; }
  .textbtn { background: none; border: 0; padding: 0; color: var(--muted); font: inherit; font-size: 12.5px; cursor: pointer; }
  .textbtn:hover { color: var(--ink); }
  :focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }

  /* Pills, dots, flags, chips */
  .pill, .flag { display: inline-block; font-size: 12px; font-weight: 500; padding: 3px 10px; border-radius: 999px; white-space: nowrap; background: var(--chip); color: var(--muted); }
  .pill.ok, .flag.in { background: var(--brand-soft); color: var(--brand-ink); }
  .pill.warn, .flag.high { background: var(--warn-bg); color: var(--warn-ink); }
  .pill.bad, .flag.low { background: var(--bad-bg); color: var(--bad-ink); }
  .pill.off, .flag.normal { background: var(--chip); color: var(--muted); }
  .status-pill { font-size: 13px; padding: 6px 12px; border-radius: 999px; background: var(--brand-soft); color: var(--brand-ink); font-weight: 500; white-space: nowrap; }
  .status-pill.high { background: var(--warn-bg); color: var(--warn-ink); }
  .status-pill.low { background: var(--bad-bg); color: var(--bad-ink); }
  .dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; flex: none; }
  .dot.bad { background: var(--bad); } .dot.warn { background: var(--warn); } .dot.ok { background: var(--brand); }
  .chip { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; padding: 6px 12px; border-radius: 999px; background: var(--card-soft); color: var(--ink); }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .tick { width: 24px; height: 24px; border-radius: 50%; background: var(--brand); color: #fff; display: grid; place-items: center; font-size: 12px; font-weight: 700; flex: none; }
  .tick.empty { background: none; border: 1.5px solid var(--ring); }
  .spinner { width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--brand-soft); border-top-color: var(--brand); display: inline-block;
    animation: ayuspin .9s linear infinite; flex: none; }
  .milestone { display: inline-flex; align-items: center; gap: 8px; padding: 7px 14px 7px 8px; border-radius: 999px; background: var(--card); font-size: 13.5px; font-weight: 500; }
  .milestone .tick { width: 22px; height: 22px; font-size: 11px; }

  /* Alerts: pills on Today, rounded banners elsewhere */
  .alert-pill { display: flex; align-items: center; gap: 12px; padding: 8px 8px 8px 22px; border-radius: 999px; background: var(--card); box-shadow: var(--sh-card); min-height: 52px; }
  .alert-pill .what { display: flex; flex-direction: column; flex: 1; min-width: 0; }
  .alert-pill .t { font-size: 15px; font-weight: 500; }
  .alert-pill .s { font-size: 12.5px; color: var(--muted); }
  .alert-pill.wrapper { border-radius: 24px; padding: 12px 12px 12px 22px; }
  .alert { border-radius: 22px; padding: 14px 20px; margin-bottom: 14px; font-size: 14px; background: var(--card); box-shadow: var(--sh-card); border-left: 4px solid var(--brand); }
  .alert.warn { border-left-color: var(--warn); background: var(--warn-bg); color: var(--warn-ink); }
  .alert.warn a { color: inherit; text-decoration: underline; }
  .alert.bad { border-left-color: var(--bad); background: var(--bad-bg); color: var(--bad-ink); }
  .alert.ok { border-left-color: var(--brand); background: var(--brand-soft); color: var(--brand-ink); }

  /* Checklist */
  .check-row { display: flex; align-items: center; gap: 14px; padding: 14px 24px; border-top: .5px solid var(--line); color: var(--ink); }
  a.check-row:hover { text-decoration: none; color: var(--ink); background: color-mix(in srgb, var(--brand-soft) 50%, transparent); }
  .check-row .txt { flex: 1; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .check-row .t { font-size: 15px; font-weight: 500; letter-spacing: -0.01em; }
  .check-row .s { font-size: 12.5px; color: var(--muted); }

  /* Source circles */
  .sources { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px 8px; }
  .src { display: flex; flex-direction: column; align-items: center; gap: 7px; color: var(--ink-2); font-size: 12px; text-align: center; }
  .src:hover { text-decoration: none; color: var(--ink); }
  .src .c { width: 56px; height: 56px; border-radius: 50%; background: var(--card); display: grid; place-items: center; position: relative; color: var(--ink); box-shadow: var(--sh-circle); }
  .src .c svg { width: 22px; height: 22px; }
  .src.off .c { background: var(--card-ghost); color: var(--faint); box-shadow: none; }
  .src .c .dot { position: absolute; top: 1px; right: 1px; width: 11px; height: 11px; box-shadow: 0 0 0 2.5px var(--card); }

  /* Locked tiles */
  .locked { display: flex; align-items: center; gap: 16px; padding: 20px 22px; border-radius: 28px; background: var(--card-ghost); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .8); }
  .locked .icon { background: var(--card); color: var(--muted); }
  .locked .t { font-size: 15px; font-weight: 500; color: var(--ink-2); }
  .locked .s { font-size: 13px; color: var(--muted); }

  /* Tables */
  table { border-collapse: collapse; width: 100%; margin-top: 8px; }
  th, td { text-align: left; padding: 10px 10px; border-top: .5px solid var(--line); font-size: 13.5px; vertical-align: top; }
  th { color: var(--muted); font-weight: 500; font-size: 12px; border-top: 0; }
  table.dense th, table.dense td { padding: 6px 8px; font-size: 12.5px; }
  .table-wrap { overflow: auto; }

  /* Forms */
  input, select, textarea { font: inherit; color: var(--ink); background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 8px 12px; }
  input:focus, select:focus, textarea:focus { outline: 2px solid var(--brand-soft); border-color: var(--brand); }
  label { font-size: 13.5px; color: var(--ink-2); }
  details > summary { cursor: pointer; color: var(--muted); font-size: 14px; }
  details > summary::marker { color: var(--faint); }
  code { background: var(--chip); padding: 1px 6px; border-radius: 6px; font: 12.5px ui-monospace, "SF Mono", Menlo, monospace; }
  pre { font: 12px/1.5 ui-monospace, "SF Mono", Menlo, monospace; background: var(--chip); border-radius: 16px; padding: 14px; overflow: auto; }

  /* Drop zones */
  .dropzone { border: 1.5px dashed var(--ring); border-radius: 22px; padding: 22px; text-align: center; color: var(--muted);
    font-size: 14px; cursor: pointer; background: var(--card-soft); transition: border-color .15s, background .15s; }
  .dropzone:hover, .dropzone.drag-over { border-color: var(--brand); background: var(--brand-soft); color: var(--ink); }

  /* Older classes */
  .warning { color: var(--warn-ink); font-size: 13px; margin: 6px 0 0; }
  .failing { color: var(--bad-ink); }
  .connected { color: var(--brand-ink); font-weight: 600; font-size: 13px; }
  .source-row { background: var(--card); border-radius: 24px; padding: 16px 22px; margin-bottom: 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; box-shadow: var(--sh-card); }
  .help-section { margin-bottom: 18px; }
  .help-section ol, .help-section ul { padding-left: 22px; margin: 8px 0 0; }
  .help-section li { margin: 6px 0; }
  .steps { list-style: none; margin: 0; padding: 0; }


  /* Flow pages: forms beside a how-to card */
  .split { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, .9fr); gap: 14px; align-items: start; }
  .field { display: flex; flex-direction: column; gap: 6px; margin-top: 14px; font-size: 13.5px; color: var(--ink-2); }
  .field input, .field select { width: 100%; box-sizing: border-box; padding: 11px 14px; font-size: 15px; }
  .field .hint { font-size: 12.5px; color: var(--muted); }
  .form-foot { display: flex; align-items: center; gap: 16px; margin-top: 20px; flex-wrap: wrap; }
  .form-foot a.quiet, a.quiet { color: var(--muted); font-size: 14px; }
  .card:not(.soft):not(.ghost) .action:not(.light) { background: var(--chip); box-shadow: none; }
  button.action { border: 0; font: inherit; font-size: 14px; font-weight: 500; cursor: pointer; }
  .numbered { list-style: none; counter-reset: n; margin: 6px 0 0; padding: 0; }
  .numbered li { counter-increment: n; display: grid; grid-template-columns: 28px 1fr; gap: 12px; padding: 11px 0; border-top: .5px solid var(--line); font-size: 14px; color: var(--ink-2); line-height: 1.5; }
  .numbered li:first-child { border-top: 0; }
  .numbered li::before { content: counter(n); width: 26px; height: 26px; border-radius: 50%; background: var(--card); color: var(--ink); display: grid; place-items: center; font-size: 12.5px; font-weight: 600; box-shadow: var(--sh-circle); }
  .card:not(.soft) .numbered li::before { background: var(--chip); box-shadow: none; }
  .choice { display: flex; align-items: center; gap: 14px; padding: 14px 4px; border-top: .5px solid var(--line); cursor: pointer; font-size: 15px; color: var(--ink); }
  .choice input { appearance: none; -webkit-appearance: none; width: 22px; height: 22px; border-radius: 50%; border: 1.5px solid var(--ring); padding: 0; margin: 0; flex: none; }
  .choice input:checked { border: 7px solid var(--brand); }
  .lock-note { display: flex; align-items: center; gap: 10px; font-size: 12.5px; color: var(--muted); margin-top: 14px; }
  .lock-note svg { width: 16px; height: 16px; flex: none; }

  /* Message pages (errors, "not available yet") */
  .message { max-width: 640px; margin: 4vh auto 0; display: flex; flex-direction: column; gap: 14px; }
  .message .card { padding: 30px 32px; }
  .message .badge { width: 52px; height: 52px; border-radius: 50%; display: grid; place-items: center; background: var(--warn-bg); color: var(--warn-ink); margin-bottom: 18px; }
  .message .badge.bad { background: var(--bad-bg); color: var(--bad-ink); }
  .message .badge svg { width: 22px; height: 22px; }
  .message h1 { font-size: 38px; }
  .message p { font-size: 15px; color: var(--ink-2); line-height: 1.55; }
  .message .details { font-size: 12.5px; color: var(--muted); background: var(--chip); border-radius: 14px; padding: 10px 14px; margin-top: 4px; overflow-wrap: anywhere; }

  /* Raw data pages */
  .filters { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
  .filters a { font-size: 13px; padding: 7px 14px; border-radius: 999px; background: var(--card-ghost); color: var(--ink-2); }
  .filters a:hover { text-decoration: none; background: var(--card); color: var(--ink); }
  .filters a.on { background: var(--ink); color: var(--on-ink); }
  .filters a .n { color: var(--faint); margin-left: 4px; font-variant-numeric: tabular-nums; }
  .filters a.on .n { color: color-mix(in oklch, var(--on-ink) 65%, transparent); }
  .count-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px; padding: 9px 0; border-top: .5px solid var(--line); font-size: 13.5px; }
  .count-row .n { font-variant-numeric: tabular-nums; color: var(--ink-2); }
  .count-row .bar { grid-column: 1 / -1; height: 4px; border-radius: 2px; background: var(--chip); overflow: hidden; }
  .count-row .bar i { display: block; height: 100%; background: linear-gradient(90deg, var(--grad-a), var(--grad-b)); border-radius: 2px; }
  .mono { font: 12px ui-monospace, "SF Mono", Menlo, monospace; }
  td.clip { max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }

  /* Help */
  .help { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 14px; align-items: start; }
  .toc { position: sticky; top: 12px; padding: 14px; }
  .toc a { display: block; padding: 8px 12px; border-radius: 12px; color: var(--ink-2); font-size: 14px; }
  .toc a:hover { background: var(--card); color: var(--ink); text-decoration: none; }
  .help-section h2 { margin: 0 0 10px; font-size: 22px; }
  .help-section p, .help-section li { font-size: 14.5px; color: var(--ink-2); line-height: 1.55; }
  .help-section .meta { font-size: 13px; }
  @media (max-width: 900px) { .split, .help { grid-template-columns: minmax(0, 1fr); } .toc { position: static; } }

  /* Narrow windows */
  @media (max-width: 900px) {
    .grid-2, .grid-3 { grid-template-columns: minmax(0, 1fr); }
    .span-2 { grid-column: auto; }
    h1 { font-size: 38px; }
  }
  @media (max-width: 640px) {
    .topbar { grid-template-columns: auto 1fr auto; padding: 14px 14px 6px; }
    .nav { justify-self: stretch; }
    main { padding: 16px 14px 32px; }
    h1 { font-size: 32px; }
    .sources { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  }

  @media print {
    html { background: #fff; }
    .topbar, footer, .no-print { display: none !important; }
    main { animation: none; padding: 0; max-width: none; }
    .card, .card.soft { background: #fff; box-shadow: none; border: .5pt solid #ccc; break-inside: avoid; }
  }
`;

// Inline icons: 20px boxes, 1.75 stroke, no provider logos.
const ICON_PATHS: Record<string, string> = {
  alert: '<path d="M10 3.5 17.5 16.5h-15z"/><path d="M10 8.5v3.5M10 14.2v.1"/>',
  plug: '<path d="M7 3v4M13 3v4M5 7h10v3a5 5 0 0 1-10 0zM10 15v2.5"/>',
  sync: '<path d="M4 10a6 6 0 0 1 10.5-4M16 10a6 6 0 0 1-10.5 4"/><path d="M14.5 2.5v3.5H11M5.5 17.5V14H9"/>',
  oura: '<circle cx="10" cy="11" r="5.5"/><path d="M7.5 3.5h5"/>',
  whoop: '<rect x="6" y="2.5" width="8" height="15" rx="3"/><path d="M6 8h8M6 12h8"/>',
  dexcom: '<circle cx="10" cy="10" r="6.5"/><circle cx="10" cy="10" r="2"/>',
  libre: '<circle cx="10" cy="10" r="6.5"/><path d="M10 6.5v3.5l2.5 1.5"/>',
  hospital: '<rect x="3.5" y="5" width="13" height="12" rx="2"/><path d="M10 8v6M7 11h6M7.5 5V3h5v2"/>',
  labs: '<path d="M8 2.5v5L3.8 15a1.6 1.6 0 0 0 1.4 2.4h9.6A1.6 1.6 0 0 0 16.2 15L12 7.5v-5M7 2.5h6M6 12h8"/>',
  apple_health: '<path d="M10 16.5s-6-3.6-6-8A3.3 3.3 0 0 1 10 6a3.3 3.3 0 0 1 6 2.5c0 4.4-6 8-6 8z"/>',
  add: '<path d="M10 4.5v11M4.5 10h11"/>',
  lock: '<rect x="4.5" y="9" width="11" height="8" rx="2"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9"/>',
  print: '<path d="M6 7.5V3h8v4.5M6 14H4a1.5 1.5 0 0 1-1.5-1.5V9A1.5 1.5 0 0 1 4 7.5h12A1.5 1.5 0 0 1 17.5 9v3.5A1.5 1.5 0 0 1 16 14h-2"/><rect x="6" y="11.5" width="8" height="5.5" rx="1"/>',
  person: '<circle cx="10" cy="7" r="3.2"/><path d="M4 17c.8-3.2 3.2-5 6-5s5.2 1.8 6 5"/>',
  doc: '<path d="M5 2.5h6.5L15 6v11.5H5z"/><path d="M11.5 2.5V6H15"/>'
};

export function icon(name: string): string {
  return `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] ?? ICON_PATHS.add}</svg>`;
}

// Nav: [href, label, routes that count as this section].
const NAV: Array<[string, string, string[]]> = [
  ["/", "Today", ["/"]],
  ["/record", "Record", ["/record"]],
  ["/insights", "Charts", ["/insights"]],
  ["/query", "Ask", ["/query", "/agent"]],
  ["/medicines", "Medicines", ["/medicines"]],
  ["/packet", "Doctor packet", ["/packet"]],
  ["/labs", "Labs", ["/labs"]],
  ["/sources", "Sources", ["/sources", "/hospitals", "/data/ehr", "/data/wearables", "/setup/wearables"]]
];

// What the shell's avatar and its dot show. The server refreshes this from
// the same "needs attention" list Today uses.
export interface ShellStatus {
  initial: string;
  attention: string[];
}
let shellStatus: ShellStatus = { initial: "", attention: [] };
export function setShellStatus(status: ShellStatus): void {
  shellStatus = status;
}

export function layout(title: string, body: string, script = "", active = ""): string {
  const section = NAV.find(([, , routes]) => routes.some((r) => (r === "/" ? active === "/" : active === r || active.startsWith(r + "/"))));
  const nav = NAV.map(([href, label]) => `<a href="${href}"${section?.[0] === href ? ' class="active" aria-current="page"' : ""}>${label}</a>`).join("");
  const attention = shellStatus.attention;
  const avatarTitle = attention.length ? `Needs attention: ${attention.join("; ")}` : "Your record";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<header class="topbar">
  <a class="brand" href="/" aria-label="AyuOS, Today"><span class="logo" aria-hidden="true"></span><span class="brand-name">Ayu</span></a>
  <nav class="nav" aria-label="Main">${nav}</nav>
  <div class="top-actions">
    <form method="post" action="/sync/now" style="margin:0"><button class="circle-btn" type="submit" title="Sync wearables now" aria-label="Sync wearables now">${icon("sync")}</button></form>
    <a class="circle-btn" href="${attention.length ? "/sources" : "/record"}" title="${escapeHtml(avatarTitle)}" aria-label="${escapeHtml(avatarTitle)}">${shellStatus.initial ? escapeHtml(shellStatus.initial) : icon("person")}${attention.length ? '<span class="dot bad"></span>' : ""}</a>
  </div>
</header>
<main>${body}</main>
<footer>Everything in AyuOS stays on this Mac. · <a href="/help">Help</a></footer>
${script ? `<script>${script}</script>` : ""}
</body>
</html>`;
}

// Home-page file drops: Apple Health export.zip and LibreView CSV.
const DROPZONE_SCRIPT = `
  function wireUpload(name, url, describe, addFields) {
    const zone = document.getElementById(name + '-dropzone');
    const input = document.getElementById(name + '-file-input');
    if (!zone || !input) return;

    async function uploadFile(file) {
      zone.textContent = 'Uploading ' + file.name + '...';
      const formData = new FormData();
      formData.append('file', file);
      if (addFields) addFields(formData);
      try {
        const res = await fetch(url, { method: 'POST', body: formData });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error || 'Upload failed');
        zone.textContent = describe(payload) + ' Redirecting...';
        window.location.href = '/data/wearables?syncing=1';
      } catch (err) {
        zone.textContent = 'Upload failed: ' + err.message + ' (drop the file again to retry)';
      }
    }

    zone.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      if (input.files[0]) uploadFile(input.files[0]);
    });
    ['dragenter', 'dragover'].forEach((evt) =>
      zone.addEventListener(evt, (e) => { e.preventDefault(); zone.classList.add('drag-over'); })
    );
    zone.addEventListener('dragleave', (e) => { e.preventDefault(); zone.classList.remove('drag-over'); });
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('drag-over');
      if (e.dataTransfer.files[0]) uploadFile(e.dataTransfer.files[0]);
    });
  }

  wireUpload('apple-health', '/upload/apple-health', (p) => 'Stored ' + p.stored + ' reading(s).');
  const libreZone = document.getElementById('libre-zone');
  if (libreZone && Intl.supportedValuesOf) {
    const current = libreZone.value;
    for (const z of Intl.supportedValuesOf('timeZone')) {
      if (z !== current) libreZone.add(new Option(z.replaceAll('_', ' '), z));
    }
  }
  wireUpload('libre', '/upload/libre', (p) =>
    'Stored ' + p.stored + ' reading(s)' + (p.first ? ' from ' + p.first.slice(0, 10) + ' to ' + p.last.slice(0, 10) : '') + ' (' + p.zone + ' time).',
    (formData) => { if (libreZone) formData.append('zone', libreZone.value); });
`;


interface LoginPageMeta {
  ehrLastFetched: string | null;
  ehrResourceCount: number;
  lastReadingByProvider: Map<string, string>;
  jobs: SyncRunSummary[];
  syncing: boolean;
  freeDiskBytes: number | null;
  fileVaultOn?: boolean | null;
  hospitalsCard?: string;
  checklist?: { wearable: boolean; hospital: boolean; labs: boolean };
  // Whether each wearable's client ID/secret has been entered on this Mac.
  wearablesConfigured?: Record<WearableProvider, boolean>;
  // Whose Libre the LibreLinkUp login follows; null when not connected.
  libreFollowing?: string | null;
  // Extra source cards (e.g. lab PDF upload) and their client-side script.
  extraCards?: string;
  extraScript?: string;
}

// Wearables sync every 30 minutes; one that hasn't managed to for this long
// has a problem worth surfacing even before its login is known to be dead.
const PROVIDER_STALE_MS = 6 * 60 * 60 * 1000;

const JOB_LABELS: Record<string, string> = {
  "wearables-oura": "Oura",
  "wearables-whoop": "Whoop",
  "wearables-dexcom": "Dexcom",
  "wearables-libre": "FreeStyle Libre (LibreLinkUp)",
  "apple-health-upload": "Apple Health upload",
  "libre-upload": "FreeStyle Libre upload",
  "lab-pdf-upload": "Lab PDF upload",
  "agent-nightly": "Assistant upkeep (nightly)"
};

function jobLabel(job: string): string {
  if (job.startsWith("ehr-import:")) return `EHR import (${job.slice("ehr-import:".length)})`;
  return JOB_LABELS[job] ?? job;
}

interface Checklist {
  wearable: boolean;
  hospital: boolean;
  labs: boolean;
}

// The numbered setup guide at the top of the home page. Each step says what
// to do and has a button for it; the first unfinished step is highlighted.
// Once everything is set up it shrinks to a one-line confirmation.
export function setupGuide(checklist: Checklist | undefined): string {
  if (!checklist) return "";
  if (checklist.wearable && checklist.hospital && checklist.labs) {
    return `<div class="alert ok row"><span>✓ <strong>You're all set.</strong> AyuOS keeps your data up to date in the background.</span><a href="/help">Setup guide</a></div>`;
  }

  const steps = [
    {
      done: true,
      title: "AyuOS is running",
      text: "It starts with your Mac and keeps collecting in the background — you never need to open it to stay in sync.",
      action: ""
    },
    {
      done: checklist.wearable,
      title: "Connect your wearable",
      text: "Log into your Oura, Whoop or Dexcom account. Your full history downloads, then new data arrives every 30 minutes.",
      action: `<a class="btn" href="/connect/oura">Connect Oura</a> <a class="btn secondary" href="/connect/whoop">Connect Whoop</a> <a class="btn secondary" href="/connect/dexcom">Connect Dexcom</a>`
    },
    {
      done: checklist.hospital,
      title: "Add your hospital",
      text: "Find your health system and log in with your MyChart account. Your records — labs, medications, conditions, visits — download to this Mac.",
      action: `<a class="btn" href="/hospitals">Find my hospital</a>`
    },
    {
      done: checklist.labs,
      title: "Add lab reports (optional)",
      text: "Drop lab report PDFs below. AyuOS reads them on this Mac and asks you to check the values before saving.",
      action: `<a class="btn secondary" href="#labs">Upload PDFs</a>`
    },
    {
      done: false,
      title: "See everything in one place",
      text: "Your health record combines all of it: problems, medications, labs, visits and wearable trends.",
      action: `<a class="btn secondary" href="/record">Open my record</a>`
    }
  ];
  const next = steps.findIndex((step) => !step.done);
  const items = steps
    .map(
      (step, i) => `
      <li class="step ${step.done ? "done" : i === next ? "next" : ""}">
        <div class="step-num">${step.done ? "✓" : i + 1}</div>
        <div class="step-body"><h3>${step.title}</h3><p>${step.text}</p></div>
        ${step.done || !step.action ? "" : `<div class="step-action">${step.action}</div>`}
      </li>`
    )
    .join("");

  return `
    <section class="card">
      <div class="row"><h2 style="margin: 0;">Set up AyuOS</h2><a href="/help">Step-by-step guide →</a></div>
      <ol class="steps" style="margin-top: 10px;">${items}</ol>
    </section>`;
}

export function fileVaultNotice(on: boolean | null | undefined): string {
  if (on !== false) return "";
  return `
    <div class="alert warn">
      <strong>Turn on FileVault to encrypt your health data on this Mac.</strong>
      It's off, so anyone with this computer's disk could read the files AyuOS stores.
      Open <a href="x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension">System Settings → Privacy &amp; Security → FileVault</a>
      and click <em>Turn On</em> (keep the recovery key somewhere safe).
    </div>`;
}

export function diskWarning(freeBytes: number | null): string {
  if (freeBytes === null || freeBytes >= DISK_WARN_BYTES) return "";
  const gb = (freeBytes / 2 ** 30).toFixed(1);
  const critical = freeBytes < DISK_CRITICAL_BYTES;
  return `
    <div class="alert ${critical ? "bad" : "warn"}">
      <strong>${critical ? "Your disk is almost full" : "Disk space is running low"}</strong> — ${gb} GB free.
      ${critical ? "Syncing will stop when it fills up." : "Syncing stops if the disk fills up."}
      Free some space (empty the Trash, delete large downloads, or clear app caches).
    </div>`;
}

function syncActivity(jobs: SyncRunSummary[]): string {
  const rows = jobs
    .map((j) => {
      const state =
        j.lastStatus === "running"
          ? `<span class="pill off">Running…</span>`
          : j.lastStatus === "success"
            ? `<span class="pill ok">OK</span>`
            : `<span class="pill bad">Failing${j.consecutiveFailures > 1 ? ` ×${j.consecutiveFailures}` : ""}</span>`;
      const error =
        j.lastStatus === "failed" && j.lastError
          ? `<div class="warning">${escapeHtml(j.lastError.slice(0, 300))}</div>`
          : "";
      return `<tr><td>${escapeHtml(jobLabel(j.job))}</td><td>${state}${error}</td><td>${formatWhen(j.lastSuccessAt)}</td></tr>`;
    })
    .join("");
  const failing = jobs.filter((j) => j.lastStatus === "failed").length;
  return `
    <details class="card" ${failing ? "open" : ""}>
      <summary>Sync activity ${failing ? `<span class="pill bad">${failing} problem${failing > 1 ? "s" : ""}</span>` : `<span class="pill ok">All good</span>`}</summary>
      <p class="meta" style="margin-top: 10px;">Wearables sync every 30 minutes and catch up as soon as your Mac wakes. Hospital records and uploads happen when you start them.</p>
      ${rows ? `<table><tr><th>What</th><th>Status</th><th>Last success</th></tr>${rows}</table>` : `<p class="meta">Nothing has synced yet.</p>`}
    </details>`;
}

function statusPill(kind: "ok" | "warn" | "bad" | "off", text: string): string {
  return `<span class="pill ${kind}">${text}</span>`;
}

export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "never";
  const diffMs = Date.now() - new Date(iso).getTime();
  const minutes = Math.round(diffMs / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

const SOURCE_NAMES: Record<string, string> = { oura: "Oura", whoop: "Whoop", dexcom: "Dexcom", libre: "Libre" };

// One status per wearable, shared by the Sources cards, Today's alert pills
// and source circles, and the shell's attention dot.
type SourceState = "live" | "off" | "bad" | "warn" | "setup";
function wearableState(connection: WearableConnection | undefined): SourceState {
  if (!connection) return "off";
  if (connection.status === "needs_reconnect") return "bad";
  const lastSync = connection.lastSyncedAt ?? connection.connectedAt;
  if (Date.now() - new Date(lastSync).getTime() > PROVIDER_STALE_MS) return "warn";
  return "live";
}

export interface SourceSummary {
  attention: AttentionItem[];
  circles: SourceCircle[];
  syncedAt: string | null;
}

export function summarizeSources(connections: WearableConnection[], meta: LoginPageMeta, hospitalsConnected: boolean, labsAdded: boolean): SourceSummary {
  const byProvider = new Map(connections.map((c) => [c.provider as string, c]));
  const attention: AttentionItem[] = [];
  for (const provider of ["oura", "whoop", "dexcom", "libre"]) {
    const c = byProvider.get(provider);
    const state = wearableState(c);
    const name = SOURCE_NAMES[provider]!;
    const since = c ? formatWhen(c.lastSyncedAt ?? c.connectedAt) : "";
    if (state === "bad") attention.push({ level: "bad", title: `${name} signed out`, sub: `New data paused · last sync ${since}`, action: { label: "Sign in", href: `/connect/${provider}` } });
    if (state === "warn") attention.push({ level: "warn", title: `${name} not syncing`, sub: `Last sync ${since}`, action: { label: "Details", href: `/sources#${provider}` } });
  }
  for (const j of meta.jobs) {
    if (j.lastStatus !== "failed" || j.job.startsWith("wearables-")) continue;
    attention.push({ level: "warn", title: `${jobLabel(j.job)} failing`, sub: (j.lastError ?? "See sync activity").slice(0, 90), action: { label: "Details", href: "/sources#activity" } });
  }
  if (meta.freeDiskBytes !== null && meta.freeDiskBytes < DISK_WARN_BYTES) {
    const critical = meta.freeDiskBytes < DISK_CRITICAL_BYTES;
    attention.push({ level: critical ? "bad" : "warn", title: critical ? "Your disk is almost full" : "Disk space is running low", sub: `${(meta.freeDiskBytes / 2 ** 30).toFixed(1)} GB free · syncing stops if it fills up`, action: { label: "How to fix", href: "/help#troubleshooting" } });
  }
  if (meta.fileVaultOn === false) {
    attention.push({ level: "warn", title: "Turn on FileVault", sub: "It encrypts your health data on this Mac", action: { label: "Open settings", href: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension" } });
  }

  const circle = (key: string, name: string, state: SourceState): SourceCircle => ({ key, name, state: state === "setup" ? "off" : state, href: `/sources#${key}` });
  const appleState: SourceState = meta.lastReadingByProvider.get("apple_health") ? "live" : "off";
  const circles: SourceCircle[] = [
    circle("oura", "Oura", wearableState(byProvider.get("oura"))),
    circle("whoop", "Whoop", wearableState(byProvider.get("whoop"))),
    circle("libre", "Libre", byProvider.get("libre") ? wearableState(byProvider.get("libre")) : meta.lastReadingByProvider.get("libre") ? "live" : "off"),
    circle("dexcom", "Dexcom", wearableState(byProvider.get("dexcom"))),
    circle("hospital", "Hospital", hospitalsConnected ? "live" : "off"),
    circle("labs", "Labs", labsAdded ? "live" : "off"),
    circle("apple_health", "Health", appleState),
    { key: "add", name: "Add", state: "off", href: "/sources" }
  ];
  const syncedAt = connections.map((c) => c.lastSyncedAt).filter((v): v is string => !!v).sort().at(-1) ?? null;
  return { attention, circles, syncedAt };
}

// Today (/).
export function todayPage(data: TodayData, summary: SourceSummary, meta: LoginPageMeta): string {
  const attention = [...summary.attention];
  if (meta.syncing) attention.unshift({ level: "ok", title: "Sync started", sub: "New data will appear over the next few minutes" });
  return layout("AyuOS", renderToday(data, { attention, setup: meta.checklist ?? { wearable: false, hospital: false, labs: false }, circles: summary.circles, syncedAt: summary.syncedAt }), "", "/");
}

// Sources (/sources): every source card, uploads, device setup, sync activity
// and the raw data views.
export function sourcesPage(connections: WearableConnection[], meta: LoginPageMeta): string {
  const byProvider = new Map(connections.map((c) => [c.provider as string, c]));

  function wearableCard(provider: WearableProvider, name: string): string {
    const connection = byProvider.get(provider);
    const lastReading = meta.lastReadingByProvider.get(provider) ?? null;
    let pill = statusPill("off", "Not connected");
    let note = `<p class="meta">Log in once; AyuOS downloads your full history and keeps it up to date.</p>`;
    let actions = `<a class="btn" href="/connect/${provider}">Connect ${name}</a>`;

    if (!connection && meta.wearablesConfigured?.[provider] === false) {
      pill = statusPill("off", "Needs setup");
      note = `<p class="meta">Enter the ${name} app credentials from the AyuOS team once, then log in with your ${name} account.</p>`;
      actions = `<a class="btn" href="/setup/wearables?then=${provider}">Set up ${name}</a>`;
    } else if (connection) {
      const lastSync = connection.lastSyncedAt ?? connection.connectedAt;
      const state = wearableState(connection);
      if (state === "bad") {
        pill = statusPill("bad", "Needs reconnecting");
        note = `<p class="warning">${name}'s login expired or was revoked, so new data can't be fetched. Reconnect to fix it.</p>`;
        actions = `<a class="btn" href="/connect/${provider}">Reconnect ${name}</a>`;
      } else if (state === "warn") {
        pill = statusPill("warn", "Not syncing");
        note = `<p class="warning">No successful sync since ${formatWhen(lastSync)}${
          connection.lastError ? ` — ${escapeHtml(connection.lastError.slice(0, 160))}` : ""
        }</p>`;
        actions = `<a class="btn secondary" href="/connect/${provider}">Reconnect</a>`;
      } else {
        pill = statusPill("ok", "Connected");
        note = `<p class="meta">Synced ${formatWhen(lastSync)} · newest reading ${formatWhen(lastReading)}</p>`;
        // Reconnecting also grants data types added since the last login.
        actions = `<a class="btn secondary" href="/data/wearables?source=${provider}">View data</a> <a href="/connect/${provider}">Reconnect</a>`;
      }
    }
    return `
      <div class="card" id="${provider}">
        <div class="card-head"><div class="icon">${icon(provider)}</div><h3>${name}</h3>${pill}</div>
        ${note}
        <div class="card-actions">${actions}</div>
      </div>`;
  }

  const appleLast = meta.lastReadingByProvider.get("apple_health");
  const appleCard = `
    <div class="card" id="apple_health">
      <div class="card-head"><div class="icon">${icon("apple_health")}</div><h3>Apple Health</h3>${appleLast ? statusPill("ok", "Imported") : statusPill("off", "Optional")}</div>
      <p class="meta">Export from the Health app on your iPhone and drop the <code>export.zip</code> here. <a href="/help#apple-health">How?</a></p>
      <div class="dropzone" id="apple-health-dropzone">Drop export.zip here, or click to choose</div>
      <input type="file" id="apple-health-file-input" accept=".zip" style="display:none;">
      ${appleLast ? `<p class="meta" style="margin: 8px 0 0;">Newest reading ${formatWhen(appleLast)} · <a href="/data/wearables?source=apple_health">View data</a></p>` : ""}
    </div>`;

  // FreeStyle Libre: live through LibreLinkUp, history from a LibreView CSV.
  const libreLast = meta.lastReadingByProvider.get("libre") ?? null;
  const libreConnection = byProvider.get("libre");
  let librePill = libreLast ? statusPill("ok", "Imported") : statusPill("off", "Not connected");
  let libreNote = `<p class="meta">Follow your Libre through <strong>LibreLinkUp</strong> and new readings arrive every 30 minutes. <a href="/help#libre">How?</a></p>`;
  let libreActions = `<a class="btn" href="/connect/libre">Connect LibreLinkUp</a>`;
  if (libreConnection) {
    const following = meta.libreFollowing ? ` · following ${escapeHtml(meta.libreFollowing)}` : "";
    const lastSync = libreConnection.lastSyncedAt ?? libreConnection.connectedAt;
    const disconnect = `<form method="post" action="/disconnect/libre" style="display: inline;"><button class="linklike" type="submit">Disconnect</button></form>`;
    const state = wearableState(libreConnection);
    if (state === "bad") {
      librePill = statusPill("bad", "Needs reconnecting");
      libreNote = `<p class="warning">The LibreLinkUp login expired or was revoked, so new readings can't be fetched. Reconnect to fix it.</p>`;
      libreActions = `<a class="btn" href="/connect/libre">Reconnect LibreLinkUp</a> ${disconnect}`;
    } else if (state === "warn") {
      librePill = statusPill("warn", "Not syncing");
      libreNote = `<p class="warning">No successful sync since ${formatWhen(lastSync)}${
        libreConnection.lastError ? ` — ${escapeHtml(libreConnection.lastError.slice(0, 160))}` : ""
      }</p>`;
      libreActions = `<a class="btn secondary" href="/connect/libre">Reconnect</a> ${disconnect}`;
    } else {
      librePill = statusPill("ok", "Connected");
      libreNote = `<p class="meta">Synced ${formatWhen(lastSync)} · newest reading ${formatWhen(libreLast)}${following}</p>`;
      libreActions = `<a class="btn secondary" href="/data/wearables?source=libre">View data</a> ${disconnect}`;
    }
  }
  const libreCard = `
    <div class="card" id="libre">
      <div class="card-head"><div class="icon">${icon("libre")}</div><h3>FreeStyle Libre</h3>${librePill}</div>
      ${libreNote}
      <div class="card-actions">${libreActions}</div>
      <details style="margin-top: 12px;">
        <summary class="meta">Add older history from a LibreView download</summary>
        <p class="meta">LibreLinkUp only reaches back 12 hours. For anything older, or a stretch when this Mac was off, download a CSV from LibreView and drop it here. <a href="/help#libre-history">How?</a></p>
        <p class="meta" style="margin: 0 0 8px;"><label for="libre-zone">Time zone your phone was set to:</label>
          <select id="libre-zone"><option value="${escapeHtml(systemTimeZone())}" selected>${escapeHtml(systemTimeZone().replaceAll("_", " "))}</option></select></p>
        <div class="dropzone" id="libre-dropzone">Drop the LibreView .csv here, or click to choose</div>
        <input type="file" id="libre-file-input" accept=".csv,text/csv" style="display:none;">
      </details>
    </div>`;

  const body = `
    <div class="page-head">
      <div><span class="eyebrow">Where your data comes from</span><h1>Sources</h1>
      <p class="lede">AyuOS collects your wearable, hospital and lab data on this Mac, automatically and privately.</p></div>
      <form method="post" action="/sync/now" style="margin:0"><button class="action" type="submit">Sync wearables now<span class="go">${icon("sync")}</span></button></form>
    </div>
    ${diskWarning(meta.freeDiskBytes)}
    ${fileVaultNotice(meta.fileVaultOn)}
    ${meta.syncing ? `<div class="alert ok">Sync started — new data will appear over the next few minutes.</div>` : ""}

    <h2 id="wearables">Wearables and sensors</h2>
    <div class="grid">
      ${wearableCard("oura", "Oura")}
      ${wearableCard("whoop", "Whoop")}
      ${wearableCard("dexcom", "Dexcom CGM")}
      ${libreCard}
      ${appleCard}
    </div>

    <h2 id="hospital">Hospitals and labs</h2>
    <div class="grid" id="labs">
      ${meta.hospitalsCard ?? ""}
      ${meta.extraCards ?? ""}
    </div>

    <h2 id="activity">Behind the scenes</h2>
    ${syncActivity(meta.jobs)}

    <h2>More</h2>
    <div class="grid">
      <a class="card soft" href="/setup/wearables" style="color:inherit"><h3>Device setup</h3><p class="meta">The Oura, Whoop and Dexcom app credentials from the AyuOS team.</p></a>
      <a class="card soft" href="/data/wearables" style="color:inherit"><h3>Wearable readings</h3><p class="meta">Every reading as stored, with counts per metric.</p></a>
      <a class="card soft" href="/data/ehr" style="color:inherit"><h3>Hospital records (raw)</h3><p class="meta">Every record as your hospitals sent it.</p></a>
    </div>
  `;
  return layout("AyuOS — Sources", body, DROPZONE_SCRIPT + (meta.extraScript ?? ""), "/sources");
}

// A full-page message for a flow that stopped: what happened, the raw
// details from the other side, and what to do next.
export function messagePage(opts: {
  title: string;
  eyebrow: string;
  explanation: string;
  details?: string;
  actions: string;
  tone?: "warn" | "bad";
  active?: string;
}): string {
  const body = `
    <div class="message">
      <div class="card">
        <div class="badge${opts.tone === "bad" ? " bad" : ""}">${icon(opts.tone === "bad" ? "alert" : "plug")}</div>
        <span class="eyebrow">${escapeHtml(opts.eyebrow)}</span>
        <h1>${escapeHtml(opts.title)}</h1>
        <p>${escapeHtml(opts.explanation)}</p>
        ${opts.details ? `<div class="details">${escapeHtml(opts.details)}</div>` : ""}
        <div class="form-foot">${opts.actions}</div>
      </div>
    </div>`;
  return layout(`AyuOS — ${opts.title}`, body, "", opts.active ?? "");
}

// LibreLinkUp login: email and password of the follower account. The
// password goes straight to LibreLinkUp and is never stored.
export function linkUpConnectPage(
  error: string | null = null,
  email = "",
  choose: { id: string; patients: Array<{ patientId: string; name: string }> } | null = null
): string {
  const form = choose
    ? `
    <form method="post" action="/connect/libre" class="card">
      <div class="card-head"><div class="icon">${icon("person")}</div><h3>Whose readings should AyuOS keep?</h3></div>
      <p class="meta">This LibreLinkUp account follows more than one person. AyuOS keeps one person's readings: pick yours.</p>
      <input type="hidden" name="pending" value="${escapeHtml(choose.id)}">
      ${choose.patients
        .map((p, i) => `<label class="choice"><input type="radio" name="patient" value="${escapeHtml(p.patientId)}"${i === 0 ? " checked" : ""}> ${escapeHtml(p.name)}</label>`)
        .join("")}
      <div class="form-foot"><button class="action" type="submit">Connect<span class="go">→</span></button><a class="quiet" href="/sources#libre">Cancel</a></div>
    </form>`
    : `
    <form method="post" action="/connect/libre" class="card">
      <div class="card-head"><div class="icon">${icon("libre")}</div><h3>Log in with LibreLinkUp</h3></div>
      <label class="field">LibreLinkUp email<input name="email" type="email" autocomplete="username" value="${escapeHtml(email)}" required></label>
      <label class="field">Password<input name="password" type="password" autocomplete="current-password" required></label>
      <div class="form-foot"><button class="action" type="submit">Connect<span class="go">→</span></button><a class="quiet" href="/sources#libre">Cancel</a></div>
      <div class="lock-note">${icon("lock")}<span>The password is sent to LibreLinkUp to log in and isn't saved. AyuOS keeps only the login LibreLinkUp gives back, in this Mac's database, encrypted.</span></div>
    </form>`;
  const body = `
    <div class="page-head">
      <div><span class="eyebrow">Sources · FreeStyle Libre</span><h1>Connect FreeStyle Libre</h1>
      <p class="lede">AyuOS follows your Libre the way a family member would, through Abbott's LibreLinkUp app. New readings arrive every 30 minutes.</p></div>
    </div>
    ${error ? `<div class="alert bad">${escapeHtml(error)}</div>` : ""}
    <div class="split">
      ${form}
      <div class="card soft">
        <div class="card-label"><span>Not set up yet?</span><span>about 5 minutes, once</span></div>
        <ol class="numbered">
          <li><span>On your phone, open the <strong>FreeStyle LibreLink</strong> app → menu → <strong>Share</strong> → <strong>Connected Apps</strong> → <strong>LibreLinkUp</strong> → <strong>Connect</strong> → <strong>Add connection</strong>, and enter an email address for AyuOS to log in with.</span></li>
          <li><span>Install the <strong>LibreLinkUp</strong> app, create an account with that email, and accept the invitation.</span></li>
          <li><span>Come back here and log in with that LibreLinkUp email and password.</span></li>
        </ol>
      </div>
    </div>`;
  return layout("AyuOS — Connect FreeStyle Libre", body, "", "/sources");
}

// Where a teammate pastes the Oura/Whoop/Dexcom app credentials the AyuOS
// team gave them. Saved to this Mac's Keychain; blank fields keep what's saved.
export function wearableSetupPage(
  configured: Record<WearableProvider, boolean>,
  then: string | null,
  error: string | null = null,
  dexcomRegion: DexcomRegion = "us"
): string {
  const regionPicker = `
      <label class="field">Dexcom account region<select name="dexcom_region">${Object.entries(DEXCOM_REGIONS)
        .map(([value, r]) => `<option value="${value}"${value === dexcomRegion ? " selected" : ""}>${escapeHtml(r.label)}</option>`)
        .join("")}</select><span class="hint">Where the Dexcom account was created. Changing it later means connecting Dexcom again.</span></label>`;
  const section = (provider: WearableProvider, name: string) => `
    <div class="card${then === provider ? "" : configured[provider] ? " soft" : ""}" id="${provider}">
      <div class="card-head"><div class="icon">${icon(provider)}</div><h3>${name}</h3>${configured[provider] ? statusPill("ok", "Saved") : statusPill("off", "Not set up")}</div>
      <p class="meta">${configured[provider] ? "Leave these blank to keep the saved credentials, or paste new ones to replace them." : `Paste the ${name} client ID and secret from the AyuOS team. Skip this if you don't use ${name}.`}</p>
      <label class="field">Client ID<input name="${provider}_client_id" autocomplete="off" spellcheck="false" placeholder="${configured[provider] ? "Saved — leave blank to keep" : ""}"></label>
      <label class="field">Client secret<input name="${provider}_client_secret" type="password" autocomplete="off" placeholder="${configured[provider] ? "••••••••" : ""}"></label>
      ${provider === "dexcom" ? regionPicker : ""}
    </div>`;
  const submit = then ? `Save and connect ${escapeHtml(PROVIDER_NAMES[then] ?? then)}` : "Save";
  const body = `
    <div class="page-head">
      <div><span class="eyebrow">Sources · Device setup</span><h1>Set up your devices</h1>
      <p class="lede">AyuOS talks to Oura, Whoop and Dexcom through the team's registered apps. Enter their credentials once; after that you just log in with your own account and everything downloads by itself.</p></div>
      <button class="action" type="submit" form="setup">${submit}<span class="go">✓</span></button>
    </div>
    ${error ? `<div class="alert bad">${escapeHtml(error)}</div>` : ""}
    <form method="post" action="/setup/wearables" id="setup">
      ${then ? `<input type="hidden" name="then" value="${escapeHtml(then)}">` : ""}
      <div class="grid-3">${section("oura", "Oura")}${section("whoop", "Whoop")}${section("dexcom", "Dexcom")}</div>
      <div class="form-foot"><button class="action" type="submit">${submit}<span class="go">✓</span></button><a class="quiet" href="/sources">Cancel</a></div>
      <div class="lock-note">${icon("lock")}<span>Saved in this Mac's Keychain, never in the AyuOS folder or the database.</span></div>
    </form>`;
  return layout("AyuOS — Set up wearables", body, "", "/sources");
}

function liveTimestamp(): string {
  const now = new Date();
  return `queried live at ${now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase()}`;
}

function viewCompleteDatabaseBlock(): string {
  return `
    <section class="card soft">
      <div class="card-head"><div class="icon">${icon("lock")}</div><h3>View the complete database</h3></div>
      <p class="meta">
        These pages show only the most recent 100 rows. To browse everything, connect any
        Postgres client (e.g. <a href="https://eggerapps.at/postico2/" target="_blank">Postico</a>)
        with these details. The password is unique to this computer and kept in the macOS Keychain;
        print it in Terminal with
        <code>security find-generic-password -s AyuOS -a database-password -w</code>
      </p>
      <table class="dense">
        <tr><th>Host</th><td class="mono">127.0.0.1</td></tr>
        <tr><th>Port</th><td class="mono">${process.env.AYUOS_DB_PORT ?? 5435}</td></tr>
        <tr><th>Database</th><td class="mono">ayuos</td></tr>
        <tr><th>User</th><td class="mono">ayuos</td></tr>
      </table>
    </section>
  `;
}

// "2026-12-06 19:00:03" in this Mac's time zone, whatever the driver hands back.
function stamp(value: unknown): string {
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value ?? "");
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// Counts as rows with a thin bar, largest first.
function countRows(items: Array<{ label: string; count: number }>): string {
  const max = Math.max(1, ...items.map((i) => i.count));
  return items
    .map(
      (i) => `<div class="count-row"><span>${escapeHtml(i.label)}</span><span class="n">${i.count.toLocaleString("en-US")}</span><span class="bar"><i style="width:${Math.max(1, (i.count / max) * 100).toFixed(1)}%"></i></span></div>`
    )
    .join("");
}

function syncingNote(href: string, what: string): string {
  return `<div class="alert-pill" style="margin-bottom:14px"><span class="spinner"></span><div class="what"><span class="t">${what} running in the background</span><span class="s">More rows arrive as it goes.</span></div><a class="action light" href="${href}">Refresh<span class="go">${icon("sync")}</span></a></div>`;
}

interface WearableRow {
  metric_type: string;
  ts: string;
  value: number;
  unit: string | null;
  source_provider: string;
}

export function wearablesDataPage(
  rows: WearableRow[],
  summary: Array<{ metric_type: string; count: number }>,
  bySource: Array<{ source_provider: string; count: number }>,
  activeSource: string | null,
  syncing = false
): string {
  const dataRows = rows
    .map(
      (r) =>
        `<tr><td class="mono" style="white-space:nowrap">${stamp(r.ts)}</td><td>${escapeHtml(r.metric_type)}</td><td class="num">${r.value}</td><td>${escapeHtml(r.unit ?? "")}</td><td>${escapeHtml(r.source_provider)}</td></tr>`
    )
    .join("");

  const totalCount = bySource.reduce((sum, s) => sum + s.count, 0);
  const filterLink = (label: string, source: string | null, count: number) => {
    const href = source ? `/data/wearables?source=${encodeURIComponent(source)}` : "/data/wearables";
    return `<a href="${href}"${activeSource === source ? ' class="on" aria-current="true"' : ""}>${escapeHtml(label)}<span class="n">${count.toLocaleString("en-US")}</span></a>`;
  };
  const scope = activeSource ? ` · ${escapeHtml(activeSource)} only` : "";

  const body = `
    <div class="page-head">
      <div><span class="eyebrow">Sources · Raw data · ${liveTimestamp()}</span><h1>Wearable readings</h1>
      <p class="lede">Every reading from your wearables and Apple Health, as stored. <a href="/sources">← Sources</a></p></div>
    </div>
    ${syncing ? syncingNote(activeSource ? `/data/wearables?source=${encodeURIComponent(activeSource)}` : "/data/wearables", "Sync") : ""}
    <nav class="filters" aria-label="Filter by source">
      ${filterLink("All", null, totalCount)}
      ${bySource.map((s) => filterLink(s.source_provider, s.source_provider, s.count)).join("")}
    </nav>
    <div class="grid-3">
      <div class="stack">
        <section class="card tight"><div class="card-label"><span>Rows by metric${scope}</span><span>${summary.length}</span></div>
          ${countRows(summary.map((s) => ({ label: s.metric_type, count: s.count }))) || `<div class="empty-line">No readings yet.</div>`}
        </section>
        ${viewCompleteDatabaseBlock()}
      </div>
      <section class="card tight span-2"><div class="card-label"><span>Most recent 100 readings${scope}</span></div>
        <div class="table-wrap">${dataRows ? `<table class="dense"><tr><th>Time</th><th>Metric</th><th style="text-align:right">Value</th><th>Unit</th><th>Source</th></tr>${dataRows}</table>` : `<div class="empty-line">No readings yet.</div>`}</div>
      </section>
    </div>
  `;
  return layout("AyuOS — wearable data", body, "", "/data/wearables");
}

interface EhrRow {
  source: string;
  resource_type: string;
  resource_id: string;
  patient_id: string | null;
  fetched_at: string;
}

export function ehrDataPage(
  rows: EhrRow[],
  summary: Array<{ resource_type: string; count: number }>,
  syncing = false
): string {
  const dataRows = rows
    .map(
      (r) =>
        `<tr><td class="mono" style="white-space:nowrap">${stamp(r.fetched_at)}</td><td>${escapeHtml(r.resource_type)}</td><td class="mono clip" title="${escapeHtml(r.resource_id)}">${escapeHtml(r.resource_id)}</td><td class="mono clip" title="${escapeHtml(r.patient_id ?? "")}">${escapeHtml(r.patient_id ?? "")}</td><td>${escapeHtml(r.source)}</td></tr>`
    )
    .join("");

  const body = `
    <div class="page-head">
      <div><span class="eyebrow">Sources · Raw data · ${liveTimestamp()}</span><h1>Hospital records (raw)</h1>
      <p class="lede">Every record downloaded from your hospitals, as received. <a href="/record">See them organized →</a></p></div>
    </div>
    ${syncing ? syncingNote("/data/ehr", "Import") : ""}
    <div class="grid-3">
      <div class="stack">
        <section class="card tight"><div class="card-label"><span>Records by type</span><span>${summary.length}</span></div>
          ${countRows(summary.map((s) => ({ label: s.resource_type, count: s.count }))) || `<div class="empty-line">Nothing downloaded yet. <a href="/hospitals">Add a hospital</a></div>`}
        </section>
        ${viewCompleteDatabaseBlock()}
      </div>
      <section class="card tight span-2"><div class="card-label"><span>Most recent 100 records</span></div>
        <div class="table-wrap">${dataRows ? `<table class="dense"><tr><th>Downloaded</th><th>Type</th><th>ID</th><th>Patient</th><th>Source</th></tr>${dataRows}</table>` : `<div class="empty-line">Nothing downloaded yet.</div>`}</div>
      </section>
    </div>
  `;
  return layout("AyuOS — Hospital records", body, "", "/data/ehr");
}

const PROVIDER_NAMES: Record<string, string> = { oura: "Oura", whoop: "Whoop", dexcom: "Dexcom" };

// Shown when the wearable's own login page refuses or the user cancels.
export function wearableConnectErrorPage(provider: string, error: string, description: string | null): string {
  const name = PROVIDER_NAMES[provider] ?? provider;
  const explanation =
    error === "access_denied"
      ? `The ${name} login was cancelled, or access wasn't approved. Nothing was connected.`
      : error === "request_forbidden"
        ? `${name} didn't allow this account to connect to AyuOS. This usually means the AyuOS app at ${name} hasn't been approved for this account yet — for example, an app still in development at ${name} only accepts accounts the developer has added. Ask the AyuOS team to check the ${name} developer dashboard, then try again.`
        : `${name} returned an error during login, so nothing was connected.`;
  return messagePage({
    eyebrow: `Sources · ${name}`,
    title: `Couldn't connect ${name}`,
    explanation,
    details: `Details from ${name}: ${error}${description ? ` — ${description}` : ""}`,
    tone: error === "access_denied" ? "warn" : "bad",
    actions: `<a class="action" href="/connect/${encodeURIComponent(provider)}">Try again<span class="go">→</span></a><a class="quiet" href="/sources">Back to Sources</a><a class="quiet" href="/help#troubleshooting">Help</a>`,
    active: "/sources"
  });
}
