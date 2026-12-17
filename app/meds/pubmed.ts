import type { SQL } from "bun";
import { cached, decodeEntities, httpGet, stripTags, type HttpGet } from "./web";

// PubMed (US National Library of Medicine), free. Searches favour
// meta-analyses, systematic reviews, randomised trials and guidelines; the
// answer can only cite papers fetched here, so every reference is real.

export interface Paper {
  pmid: string;
  title: string;
  journal: string;
  year: string | null;
  types: string[];
  abstract: string;
  url: string;
}

const EUTILS = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
const STRONG = "(meta-analysis[pt] OR systematic review[pt] OR randomized controlled trial[pt] OR practice guideline[pt] OR guideline[pt])";

export async function searchPubmed(sql: SQL, query: string, max = 4, get: HttpGet = httpGet): Promise<Paper[]> {
  const q = query.trim().slice(0, 300);
  const ids = await cached(sql, `pmq:${max}:${q.toLowerCase()}`, 30, async () => {
    let found = await esearch(`(${q}) AND ${STRONG}`, max, get);
    if (found.length < 2) found = [...new Set([...found, ...(await esearch(q, max, get))])].slice(0, max);
    return found;
  });
  return fetchPapers(sql, ids ?? [], get);
}

async function esearch(term: string, max: number, get: HttpGet): Promise<string[]> {
  const res = await get(`${EUTILS}/esearch.fcgi?db=pubmed&retmode=json&sort=relevance&tool=ayuos&retmax=${max}&term=${encodeURIComponent(term)}`);
  if (res.status !== 200) throw new Error(`PubMed search returned ${res.status}`);
  return (JSON.parse(res.text).esearchresult?.idlist ?? []).map(String);
}

export async function fetchPapers(sql: SQL, pmids: string[], get: HttpGet = httpGet): Promise<Paper[]> {
  if (!pmids.length) return [];
  const rows = (await sql`SELECT key, data FROM meds.web_cache WHERE key IN ${sql(pmids.map((p) => `pm:${p}`))}`) as { key: string; data: Paper }[];
  const have = new Map(rows.map((r) => [r.key.slice(3), r.data]));
  const missing = pmids.filter((p) => !have.has(p));
  if (missing.length) {
    const res = await get(`${EUTILS}/efetch.fcgi?db=pubmed&retmode=xml&tool=ayuos&id=${missing.join(",")}`);
    if (res.status !== 200) throw new Error(`PubMed fetch returned ${res.status}`);
    for (const p of parsePubmedXml(res.text)) {
      have.set(p.pmid, p);
      await sql`INSERT INTO meds.web_cache (key, data) VALUES (${`pm:${p.pmid}`}, ${JSON.stringify(p)}::text::jsonb) ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`;
    }
  }
  return pmids.map((p) => have.get(p)).filter((p): p is Paper => !!p);
}

export function parsePubmedXml(xml: string): Paper[] {
  const out: Paper[] = [];
  for (const art of xml.split(/<PubmedArticle>/).slice(1)) {
    const pmid = art.match(/<PMID[^>]*>(\d+)<\/PMID>/)?.[1];
    if (!pmid) continue;
    const title = stripTags(art.match(/<ArticleTitle[^>]*>([\s\S]*?)<\/ArticleTitle>/)?.[1] ?? "");
    const journal = decodeEntities(art.match(/<ISOAbbreviation>([\s\S]*?)<\/ISOAbbreviation>/)?.[1] ?? art.match(/<Title>([\s\S]*?)<\/Title>/)?.[1] ?? "");
    const year = art.match(/<PubDate>[\s\S]*?<Year>(\d{4})<\/Year>/)?.[1] ?? art.match(/<MedlineDate>(\d{4})/)?.[1] ?? null;
    const types = [...art.matchAll(/<PublicationType(?:\s[^>]*)?>([\s\S]*?)<\/PublicationType>/g)].map((m) => decodeEntities(m[1]!));
    const abstract = [...art.matchAll(/<AbstractText(\s[^>]*)?>([\s\S]*?)<\/AbstractText>/g)].map((m) => {
      const label = (m[1] ?? "").match(/Label="([^"]+)"/)?.[1];
      return `${label ? label + ": " : ""}${stripTags(m[2]!)}`;
    }).join("\n");
    out.push({ pmid, title, journal, year, types, abstract: abstract.slice(0, 4000), url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` });
  }
  return out;
}
