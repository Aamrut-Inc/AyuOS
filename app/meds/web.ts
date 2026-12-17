import type { SQL } from "bun";

// Fetching and caching public references (openFDA, PubMed). Injectable for tests.

export type HttpGet = (url: string) => Promise<{ status: number; text: string }>;

export const httpGet: HttpGet = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000), headers: { "user-agent": "AyuOS (personal health app)" } });
  return { status: res.status, text: await res.text() };
};

// Returns the cached value when younger than maxAgeDays, else runs load() and
// stores its result. A null result is not cached.
export async function cached<T>(sql: SQL, key: string, maxAgeDays: number, load: () => Promise<T | null>): Promise<T | null> {
  const [row] = await sql`SELECT data FROM meds.web_cache WHERE key = ${key} AND fetched_at > now() - make_interval(days => ${maxAgeDays})`;
  if (row) return row.data as T;
  const value = await load();
  if (value !== null) {
    await sql`
      INSERT INTO meds.web_cache (key, data) VALUES (${key}, ${JSON.stringify(value)}::text::jsonb)
      ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`;
  }
  return value;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
}

export function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/[ \t ]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}
