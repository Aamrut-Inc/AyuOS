// The number check: every number the AI writes must come from the bundle
// code gave it. Numbers in the bundle (and in its display strings, such as
// "6 h 12 min" or "16 Sep – 14 Dec 2026") are allowed, plus their roundings to
// 0, 1 and 2 decimals. Anything else is reported. Every `refs` id must exist.
// Pure functions, tested in numbercheck.test.ts.

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;

// Numbers written in text: "5,840" → 5840, "96.1%" → 96.1, "144/90" → 144, 90,
// "−5" → 5 (signs are ignored: "down 5" and "-5" are the same number).
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const raw = m[0].replace(/,(?=\d{3}\b)/g, "");
    const n = Number(raw.replace(/,/g, ""));
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

function addVariants(set: Set<string>, n: number): void {
  const a = Math.abs(n);
  for (const v of [a, Math.round(a), Number(a.toFixed(1)), Number(a.toFixed(2))]) set.add(String(v));
}

// Every number found anywhere in the bundle: number values and numbers in strings.
export function allowedNumbers(bundle: unknown): Set<string> {
  const set = new Set<string>();
  const walk = (node: unknown): void => {
    if (typeof node === "number") addVariants(set, node);
    else if (typeof node === "string") for (const n of numbersIn(node)) addVariants(set, n);
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object") Object.values(node).forEach(walk);
  };
  walk(bundle);
  return set;
}

// Every `id` field in the bundle (metrics, flags, "reason").
export function bundleIds(bundle: unknown): Set<string> {
  const ids = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) {
        if (k === "id" && typeof v === "string") ids.add(v);
        else walk(v);
      }
    }
  };
  walk(bundle);
  return ids;
}

export interface WrittenItem {
  text: string;
  refs: string[];
}

export interface CheckResult {
  ok: boolean;
  problems: string[];
  numbersChecked: number;
}

export function checkWriting(items: WrittenItem[], bundle: unknown): CheckResult {
  const allowed = allowedNumbers(bundle);
  const ids = bundleIds(bundle);
  const problems: string[] = [];
  let numbersChecked = 0;
  for (const item of items) {
    for (const n of numbersIn(item.text)) {
      numbersChecked++;
      if (!allowed.has(String(n))) problems.push(`"${n}" in "${item.text}" is not in the data`);
    }
    for (const ref of item.refs) {
      if (!ids.has(ref)) problems.push(`reference "${ref}" does not exist`);
    }
  }
  return { ok: problems.length === 0, problems, numbersChecked };
}
