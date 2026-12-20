import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { PrivacyGuard } from "../../agent/gateway/privacy";
import type { ModelAdapter, ProviderRequest } from "../../agent/gateway/types";
import { askMedicines, buildFacts, checkAnswer, stripIds, verdictFor, type Answer, type SourceItem } from "./ask";
import { findLabel, labelExcerpt, tableText } from "./labels";
import { parsePubmedXml, searchPubmed } from "./pubmed";
import type { HttpGet } from "./web";
import { interactionsBetween, profileIngredient } from "./interactions";
import { nameVariants } from "./names";
import { personalCautions, type HealthFacts } from "./personal";
import { cleanQuery, lookupByName, resolveMedicine, type Fetcher } from "./rxnorm";
import { loadBnf, loadDdinter, parseDdinterCsv, tableLinks } from "./sources";
import { addTrial, parseTrialForm } from "./trials";

// Runs against the ayuos_test database (test/setup.ts), with a small BNF
// fixture shaped like extract_interactions.py's output.

let sql: SQL;
let dir: string;

const bullet = (entry: string, text: string, severity: string | null, entities: [string, string, string[]][], action: string | null = null) =>
  JSON.stringify({
    kind: "interaction", entry, page: 1500, text, effect: text, action, severity, evidence: "Study",
    entities: entities.map(([type, name, members]) => ({ type, name, members })), also_see_tables: []
  });

beforeAll(async () => {
  sql = new SQL(process.env.DATABASE_URL!);
  dir = mkdtempSync(join(tmpdir(), "meds-"));
  writeFileSync(join(dir, "interactions.jsonl"), [
    bullet("Macrolides", "Clarithromycin is predicted to increase the exposure to statins (simvastatin). Avoid.", "Severe",
      [["drug", "Clarithromycin", []], ["class", "statins", ["simvastatin"]]], "Avoid."),
    // Same interaction worded under the other party: kept once in results.
    bullet("Statins", "Macrolides (clarithromycin) are predicted to increase the exposure to simvastatin. Avoid.", "Severe",
      [["class", "Macrolides", ["clarithromycin"]], ["drug", "simvastatin", []]], "Avoid."),
    bullet("Coumarins", "Paracetamol increases the anticoagulant effect of coumarins.", "Moderate",
      [["drug", "Paracetamol", []], ["class", "coumarins", []]]),
    JSON.stringify({ kind: "note", entry: "Antiarrhythmics", page: 1485, text: "Amiodarone has a long half-life.", effect: "", action: null, severity: null, evidence: null, entities: [] })
  ].join("\n"));
  writeFileSync(join(dir, "entries.jsonl"), [
    JSON.stringify({ entry: "Warfarin", redirect: "coumarins", tables: [], page: 1673 }),
    JSON.stringify({ entry: "Atorvastatin", redirect: "statins", tables: [], page: 1500 }),
    JSON.stringify({ entry: "Simvastatin", redirect: "statins", tables: [], page: 1500 }),
    JSON.stringify({ entry: "Ibuprofen", redirect: "NSAIDs", tables: [], page: 1574 }),
    JSON.stringify({ entry: "Lisinopril", redirect: "ACE inhibitors", tables: [], page: 1587 })
  ].join("\n"));
  const table = (n: number, title: string, intro: string, members: string[]) => JSON.stringify({ table: n, title, intro, page: 1469, members });
  writeFileSync(join(dir, "tables.jsonl"), [
    table(2, "Drugs that cause nephrotoxicity", "Concurrent use of two or more drugs from the list might increase this risk.", ["ibuprofen"]),
    table(3, "Drugs with anticoagulant effects", "Concurrent use … might increase the risk of bleeding; concurrent use of drugs with antiplatelet effects (see table of drugs with antiplatelet effects) might also increase this risk.", ["warfarin"]),
    table(4, "Drugs with antiplatelet effects", "Concurrent use … (see table of drugs with anticoagulant effects) might also increase this risk.", ["ibuprofen", "aspirin"]),
    table(16, "Drugs that increase serum potassium", "Concurrent use … might increase the risk of hyperkalaemia.", ["ibuprofen", "lisinopril"])
  ].join("\n"));
  await sql`DELETE FROM meds.web_cache`;
  await loadBnf(sql, dir, "BNF fixture");
}, 60_000);

afterAll(async () => {
  await sql`DELETE FROM meds.sources`;
  await sql`DELETE FROM meds.trial_log`;
  await sql`DELETE FROM meds.rxnorm_cache`;
  await sql`DELETE FROM meds.unmatched`;
  await sql`DELETE FROM meds.web_cache`;
  await sql?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("names", () => {
  test("US and UK spellings and salt forms", () => {
    expect(nameVariants("Acetaminophen")).toContain("paracetamol");
    expect(nameVariants("salbutamol")).toContain("albuterol");
    expect(nameVariants("metformin hydrochloride")).toContain("metformin");
  });
  test("RxNav query cleaning drops strengths and forms", () => {
    expect(cleanQuery("Ibuprofen 400 MG Oral Tablet")).toBe("ibuprofen");
    expect(cleanQuery("Zepbound 2.5 mg/0.5 mL injection")).toBe("zepbound");
  });
});

describe("rxnorm", () => {
  const fake: Fetcher = async (url) => {
    if (url.includes("rxcui.json?name=advil")) return { idGroup: { rxnormId: ["153010"] } };
    if (url.includes("rxcui.json?name=")) return { idGroup: {} };
    if (url.includes("approximateTerm")) return { approximateGroup: { candidate: [{ rxcui: "1", score: "3.1" }] } };
    if (url.includes("/153010/properties")) return { properties: { rxcui: "153010", name: "Advil", tty: "BN" } };
    if (url.includes("/153010/related")) return { relatedGroup: { conceptGroup: [{ tty: "IN", conceptProperties: [{ rxcui: "5640", name: "ibuprofen" }] }] } };
    throw new Error(`unexpected ${url}`);
  };
  test("brand to ingredient", async () => {
    const r = await lookupByName("Advil", fake);
    expect(r.status).toBe("matched");
    expect(r.ingredients).toEqual([{ rxcui: "5640", name: "ibuprofen" }]);
  });
  test("a cached lookup comes back as an array, not a JSON string", async () => {
    await resolveMedicine(sql, "Advil", [], fake);
    const again = await resolveMedicine(sql, "Advil", [], async () => { throw new Error("should use the cache"); });
    expect(again.ingredients).toEqual([{ rxcui: "5640", name: "ibuprofen" }]);
  });
  test("low-scoring guesses are not used", async () => {
    expect((await lookupByName("notadrug", fake)).status).toBe("unmatched");
  });
});

describe("interaction lookup (BNF fixture)", () => {
  const between = async (a: string, b: string) => interactionsBetween(sql, await profileIngredient(sql, a), await profileIngredient(sql, b));

  test("a class with a member list applies only to its members", async () => {
    const r = await between("clarithromycin", "simvastatin");
    expect(r.filter((i) => i.kind === "statement")).toHaveLength(1); // two wordings, one result
    expect(r[0]!.severity).toBe("Severe");
    expect(await between("clarithromycin", "atorvastatin")).toHaveLength(0); // statins (simvastatin) only
  });
  test("redirects put a drug in its class; US names find UK entries", async () => {
    const r = await between("acetaminophen", "warfarin");
    expect(r).toHaveLength(1);
    expect(r[0]!.severity).toBe("Moderate");
  });
  test("shared-effect tables and linked tables", async () => {
    const potassium = await between("ibuprofen", "lisinopril");
    expect(potassium.map((i) => i.table?.title)).toEqual(["Drugs that increase serum potassium"]);
    const bleeding = await between("warfarin", "ibuprofen");
    expect(bleeding).toHaveLength(1);
    expect(bleeding[0]!.table!.title).toBe("Drugs with anticoagulant effects + drugs with antiplatelet effects");
  });
  test("table links come from the tables' own text", () => {
    const links = tableLinks([
      { table: 3, title: "Drugs with anticoagulant effects", intro: "(see table of drugs with antiplatelet effects)" },
      { table: 4, title: "Drugs with antiplatelet effects", intro: "" }
    ]);
    expect(links).toContainEqual([3, 4]);
    expect(links).toContainEqual([4, 3]);
  });
  test("an ingredient no source knows is reported as unknown", async () => {
    expect((await profileIngredient(sql, "tirzepatide")).known).toBe(false);
  });
});

describe("DDInter", () => {
  test("CSV parsing maps levels to severities", () => {
    const rows = parseDdinterCsv("DDInterID_A,Drug_A,DDInterID_B,Drug_B,Level\nDDInter1,Warfarin,DDInter2,Aspirin,Major\nDDInter3,X,DDInter4,Y,Minor\n");
    expect(rows).toEqual([{ a: "warfarin", b: "aspirin", severity: "Severe" }, { a: "x", b: "y", severity: "Mild" }]);
  });
  test("loaded pairs are found, after BNF results", async () => {
    const ddir = mkdtempSync(join(tmpdir(), "ddinter-"));
    writeFileSync(join(ddir, "ddinter_downloads_code_B.csv"), "DDInterID_A,Drug_A,DDInterID_B,Drug_B,Level\nDDInter1,Warfarin,DDInter2,Paracetamol,Moderate\nDDInter1,Warfarin,DDInter5,Aspirin,Major\n");
    writeFileSync(join(ddir, "ddinter_downloads_code_A.csv"), "DDInterID_A,Drug_A,DDInterID_B,Drug_B,Level\nDDInter5,Aspirin,DDInter1,Warfarin,Moderate\n");
    expect((await loadDdinter(sql, ddir)).pairs).toBe(2); // the duplicate pair keeps the more severe level
    const r = await interactionsBetween(sql, await profileIngredient(sql, "acetaminophen"), await profileIngredient(sql, "warfarin"));
    expect(r.map((i) => i.source)).toEqual(["bnf", "ddinter"]);
    const aspirin = await interactionsBetween(sql, await profileIngredient(sql, "aspirin"), await profileIngredient(sql, "warfarin"));
    expect(aspirin.find((i) => i.source === "ddinter")!.severity).toBe("Severe");
    await sql`DELETE FROM meds.sources WHERE source = 'ddinter'`;
    rmSync(ddir, { recursive: true, force: true });
  });
});

describe("personal checks", () => {
  const facts = (over: Partial<HealthFacts["labs"]> = {}, age: number | null = 40): HealthFacts => ({
    age,
    labs: { egfr: null, creatinine: null, alt: null, ast: null, bilirubin: null, potassium: null, sodium: null, ...over },
    bp: null,
    allergies: [],
    conditions: []
  });
  const lab = (name: string, value: number, low: number | null, high: number | null) => ({ name, value, text: null, unit: null, date: "2026-11-01", flag: null, refLow: low, refHigh: high });

  test("a nephrotoxic drug with low eGFR raises a kidney caution citing the BNF list", async () => {
    const c = await personalCautions(sql, await profileIngredient(sql, "ibuprofen"), facts({ egfr: lab("eGFR", 52, 60, null) }));
    expect(c[0]).toMatchObject({ topic: "kidney", table: { title: "Drugs that cause nephrotoxicity" } });
  });
  test("normal results raise nothing; age 65+ adds the BNF age note", async () => {
    expect(await personalCautions(sql, await profileIngredient(sql, "ibuprofen"), facts({ egfr: lab("eGFR", 95, 60, null) }))).toEqual([]);
    const old = await personalCautions(sql, await profileIngredient(sql, "ibuprofen"), facts({}, 70));
    expect(old.map((x) => x.topic)).toEqual(["age"]);
  });
  test("high potassium with a potassium-raising drug", async () => {
    const c = await personalCautions(sql, await profileIngredient(sql, "lisinopril"), facts({ potassium: lab("Potassium", 5.8, 3.5, 5.1) }));
    expect(c.map((x) => x.topic)).toEqual(["potassium"]);
  });
});

describe("FDA labels", () => {
  const label = (generic: string, extra: Record<string, unknown> = {}) => ({
    set_id: `set-${generic}`, effective_time: "20261209",
    openfda: { brand_name: [generic.toUpperCase()], generic_name: [generic.toUpperCase()], route: ["ORAL"], product_type: ["HUMAN PRESCRIPTION DRUG"] },
    ...extra
  });
  test("picks a single-ingredient label, maps sections and tables, and caches it", async () => {
    let calls = 0;
    const get: HttpGet = async () => {
      calls++;
      return { status: 200, text: JSON.stringify({ results: [
        label("amlodipine and atorvastatin", { adverse_reactions: ["combo"], mechanism_of_action: ["combo"] }),
        label("atorvastatin calcium", {
          adverse_reactions: ["6 ADVERSE REACTIONS The most common adverse reactions (≥2%) were nasopharyngitis and arthralgia [see Warnings ( 5.1 )]."],
          adverse_reactions_table: ['<table><caption>Table 1: Adverse Reactions</caption><tbody><tr><td>Diarrhea</td><td>6.8%</td></tr></tbody><tfoot><tr><td>a Includes loose stools.</td></tr></tfoot></table>'],
          mechanism_of_action: ["Atorvastatin inhibits HMG-CoA reductase."]
        })
      ] }) };
    };
    const l = await findLabel(sql, { ingredient: "atorvastatin" }, get);
    expect(l!.generic).toBe("atorvastatin calcium");
    expect(l!.effective).toBe("2026-12-09");
    const side = labelExcerpt(l!, "side_effects", [], 5000);
    expect(side).toContain("nasopharyngitis and arthralgia.");
    expect(side).not.toContain("see Warnings");
    expect(side).toContain("Diarrhea | 6.8%");
    expect(side).toContain("Notes: a Includes loose stools.");
    await findLabel(sql, { ingredient: "atorvastatin" }, async () => { throw new Error("should use the cache"); });
    expect(calls).toBe(1);
  });
  test("long sections keep the start plus passages with the question's keywords", () => {
    const text = "Start. " + "Filler sentence. ".repeat(300) + "Fatigue was reported in 7%. " + "More filler. ".repeat(200);
    const l = { setId: "x", brand: null, generic: "x", route: null, productType: null, effective: null, url: "", fields: { adverse_reactions: text } };
    const ex = labelExcerpt(l, "side_effects", ["fatigue"], 1500);
    expect(ex.startsWith("Start.")).toBe(true);
    expect(ex).toContain("Fatigue was reported in 7%.");
    expect(ex.length).toBeLessThan(1700);
  });
  test("table text", () => {
    expect(tableText("<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>")).toBe("A | B\n1 | 2");
  });
});

const PUBMED_XML = `<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID Version="1">20167359</PMID><Article><Journal><JournalIssue><PubDate><Year>2010</Year></PubDate></JournalIssue><Title>Lancet</Title><ISOAbbreviation>Lancet</ISOAbbreviation></Journal><ArticleTitle>Statins and risk of incident diabetes: a collaborative meta-analysis of randomised statin trials.</ArticleTitle><Abstract><AbstractText Label="FINDINGS">Statin therapy was associated with a 9% increased risk for incident diabetes (odds ratio 1.09; 95% CI 1.02&#x2013;1.17), treatment of 255 patients for 4 years resulted in one extra case of diabetes.</AbstractText></Abstract><PublicationTypeList><PublicationType UI="D016428">Journal Article</PublicationType><PublicationType UI="D017418">Meta-Analysis</PublicationType></PublicationTypeList></Article></MedlineCitation></PubmedArticle></PubmedArticleSet>`;

describe("PubMed", () => {
  test("parses abstracts", () => {
    const [p] = parsePubmedXml(PUBMED_XML);
    expect(p).toMatchObject({ pmid: "20167359", journal: "Lancet", year: "2010", types: ["Journal Article", "Meta-Analysis"] });
    expect(p!.abstract).toContain("FINDINGS: Statin therapy");
    expect(p!.abstract).toContain("1.02–1.17");
  });
  test("searches strong evidence first, falls back to all papers when few", async () => {
    const terms: string[] = [];
    const get: HttpGet = async (url) => {
      if (url.includes("esearch")) {
        const term = decodeURIComponent(url.match(/term=([^&]+)/)![1]!);
        terms.push(term);
        return { status: 200, text: JSON.stringify({ esearchresult: { idlist: term.includes("meta-analysis[pt]") ? [] : ["20167359"] } }) };
      }
      return { status: 200, text: PUBMED_XML };
    };
    const papers = await searchPubmed(sql, "statin diabetes", 4, get);
    expect(papers.map((p) => p.pmid)).toEqual(["20167359"]);
    expect(terms).toHaveLength(2);
    expect(terms[0]).toContain("meta-analysis[pt]");
  });
});

describe("answer check", () => {
  const facts = buildFacts(
    [{ source: "bnf", kind: "statement", a: "clarithromycin", b: "simvastatin", severity: "Severe", evidence: "Study", effect: "x", action: "Avoid.", text: "x", page: 1596, table: null }],
    [], []
  );
  const sources: SourceItem[] = [
    { id: "I1", type: "interaction", title: "", url: null, data: { severity: "Severe", page: 1596 } },
    { id: "P1", type: "paper", title: "", url: null, data: { abstract: "a 9% increased risk; 255 patients for 4 years, one extra case" } },
    { id: "H1", type: "record", title: "", url: null, data: { title: "HbA1c", data: { results: [{ value: 5.9 }] } } }
  ];
  const good: Answer = {
    summary: "Statins slightly raise diabetes risk; one severe interaction was found.",
    medicines: [{ name: "Simvastatin", plain: "Clarithromycin with simvastatin is a Severe interaction (BNF p. 1596).", cites: ["I1"] }],
    key_points: [{ text: "Across trials, risk rose 9% (relative): 1 extra case per 255 people over 4 years. Your HbA1c is 5.9.", cites: ["P1", "H1"] }],
    comparison: null,
    questions: ["Is my HbA1c of 5.9 a reason to prefer one statin over another?"],
    gaps: []
  };
  test("a faithful answer passes", () => {
    expect(checkAnswer(good, sources, facts, "statins and diabetes?")).toEqual([]);
  });
  test("numbers must come from the cited source, not just any source", () => {
    const moved: Answer = { ...good, key_points: [{ text: "Risk rose 9%.", cites: ["H1"] }] };
    expect(checkAnswer(moved, sources, facts, "q").join("\n")).toContain("number 9, which isn't in the sources it cites (H1)");
  });
  test("invented sources and numbers, changed severities, instructions and uncovered facts are caught", () => {
    const bad: Answer = {
      summary: "Muscle damage happens in 30% of people.",
      medicines: [{ name: "x", plain: "This is a mild interaction.", cites: ["I1", "P9"] }],
      key_points: [{ text: "word ".repeat(60), cites: [] }],
      comparison: { title: "t", columns: ["a", "b"], rows: [{ label: "r", cells: [{ text: "ok", cites: [] }] }] },
      questions: ["You should stop taking simvastatin."],
      gaps: []
    };
    const issues = checkAnswer(bad, sources, facts, "q").join("\n");
    expect(issues).toContain("number 30");
    expect(issues).toContain("P9, which aren't sources");
    expect(issues).toContain('says "mild"');
    expect(issues).toContain("tells them what to do");
    expect(issues).toContain("has 1 cells for 2 columns");
    expect(issues).toContain("key point 1 is 60 words");
  });
  test("source ids written into the text are removed; digits inside words aren't numbers", () => {
    const ids = new Set(["P1", "H2", "H3", "L3"]);
    expect(stripIds("Risk rose 9% [P1][L3]. Your HbA1c (H2–H3) is high.", ids)).toBe("Risk rose 9%. Your HbA1c is high.");
    expect(stripIds("H1 blockers differ (see P1).", ids)).toBe("H1 blockers differ (see).");
    const a: Answer = { ...good, key_points: [{ text: "Your HbA1c is above the normal range.", cites: ["H1"] }] };
    expect(checkAnswer(a, sources, facts, "q")).toEqual([]);
  });
  test("an \"Aspect\" first column is folded into the row labels", async () => {
    const ids = new Set<string>();
    const { cleanAnswerForTest } = await import("./ask");
    const a = cleanAnswerForTest({ ...good, comparison: { title: "t", columns: ["Aspect", "A", "B"], rows: [{ label: "Mechanism", cells: [{ text: "", cites: [] }, { text: "x", cites: [] }, { text: "y", cites: [] }] }] } }, ids);
    expect(a.comparison!.columns).toEqual(["A", "B"]);
    expect(a.comparison!.rows[0]!.cells.map((c) => c.text)).toEqual(["x", "y"]);
  });
  test("numbers from the question itself are allowed", () => {
    const a: Answer = { ...good, summary: "You took 2.5 mg and then 5 mg." };
    expect(checkAnswer(a, sources, facts, "I took Zepbound 2.5 mg then 5 mg")).toEqual([]);
  });
});

describe("verdict tags (decided by code)", () => {
  const stmt = (a: string, b: string, severity: string | null, source = "bnf") => ({ source, kind: "statement", a, b, severity, evidence: null, effect: `${a} increases the risk of bleeding.`, action: null, text: "x", page: 1, table: null }) as any;
  const ctx = (interactions: any[], extra: Partial<Parameters<typeof verdictFor>[2]> = {}) => {
    const factList = buildFacts(interactions, [], []);
    return { interactions, cautions: [], allergies: [], allergyFor: new Map(), factList, fromName: () => [], noData: [], hasCurrent: true, ...extra };
  };
  test("the worst finding sets the tag", () => {
    const v = verdictFor("Ibuprofen", ["ibuprofen"], ctx([stmt("ibuprofen", "lisinopril", "Mild"), stmt("ibuprofen", "warfarin", "Severe", "ddinter")]));
    expect(v.level).toBe("serious");
    expect(v.reasons.map((r) => r.text)).toEqual(["With Warfarin: Severe (DDInter).", "With Lisinopril: Mild. ibuprofen increases the risk of bleeding."]);
  });
  test("moderate and unknown severities are caution; nothing found is none; unknown drugs are unknown", () => {
    expect(verdictFor("A", ["a"], ctx([stmt("a", "b", "Moderate")])).level).toBe("caution");
    const mixed = verdictFor("A", ["a"], ctx([stmt("a", "c", "Unknown", "ddinter"), stmt("a", "b", "Moderate")]));
    expect(mixed.level).toBe("caution");
    expect(mixed.reasons.map((r) => r.text)).toEqual(["With B: Moderate. a increases the risk of bleeding.", "With C: interaction listed, severity not rated (DDInter)."]);
    expect(verdictFor("A", ["a"], ctx([stmt("c", "b", "Severe")])).level).toBe("none");
    expect(verdictFor("Tirzepatide", ["tirzepatide"], ctx([], { noData: ["tirzepatide"] }))).toMatchObject({ level: "unknown", note: expect.stringContaining("Not in the interaction sources") });
    expect(verdictFor("Xyz", [], ctx([])).level).toBe("unknown");
  });
  test("an allergy is serious", () => {
    const allergy = { substance: "Penicillin", criticality: "high", reactions: "rash" };
    const factList = buildFacts([], [], [allergy]);
    const v = verdictFor("Amoxicillin", ["amoxicillin"], { ...ctx([]), allergies: [allergy], allergyFor: new Map([[allergy, ["amoxicillin"]]]), factList });
    expect(v.level).toBe("serious");
  });
});

describe("askMedicines end to end", () => {
  test("plan, interactions, label, PubMed, record and notes reach the answer; the check passes", async () => {
    await sql`DELETE FROM meds.trial_log`;
    await addTrial(sql, { medicine: "Lisinopril 10 mg", dose: "10 mg", started_on: "2026-01-01", stopped_on: null, worked: "yes", side_effects: null, notes: null });
    await addTrial(sql, { medicine: "Zepbound", dose: "2.5 mg", started_on: "2026-05-01", stopped_on: "2026-06-26", worked: "partly", side_effects: "tired after each injection", notes: null });
    const fetcher: Fetcher = async (url) => {
      const name = decodeURIComponent(url.match(/name=([^&]+)/)?.[1] ?? "");
      const ids: Record<string, string> = { ibuprofen: "5640", lisinopril: "29046", zepbound: "2601723", tirzepatide: "2601723" };
      if (url.includes("rxcui.json?name=")) return { idGroup: ids[name] ? { rxnormId: [ids[name]] } : {} };
      if (url.includes("approximateTerm")) return { approximateGroup: {} };
      const id = url.match(/rxcui\/(\d+)\//)?.[1]!;
      const ing = { "5640": "ibuprofen", "29046": "lisinopril", "2601723": "tirzepatide" }[id]!;
      if (url.includes("/properties")) return { properties: { rxcui: id, name: ing, tty: "IN" } };
      throw new Error(url);
    };
    const get: HttpGet = async (url) => {
      if (url.includes("api.fda.gov")) {
        return { status: 200, text: JSON.stringify({ results: [{
          set_id: "s1", effective_time: "20260101",
          openfda: { brand_name: ["IBUPROFEN"], generic_name: ["IBUPROFEN"], route: ["ORAL"], product_type: ["HUMAN PRESCRIPTION DRUG"] },
          warnings: ["NSAIDs can cause hyperkalemia and renal toxicity."], adverse_reactions: ["Dyspepsia occurred in 3% to 9%."]
        }] }) };
      }
      if (url.includes("esearch")) return { status: 200, text: JSON.stringify({ esearchresult: { idlist: ["20167359"] } }) };
      return { status: 200, text: PUBMED_XML };
    };
    const calls: ProviderRequest[] = [];
    const adapter: ModelAdapter = {
      name: "fake",
      async call(req) {
        calls.push(req);
        const reply = req.purpose === "meds_plan"
          ? { medicines: [{ name: "ibuprofen", brand: null, route: "oral", group: null }], together: false, label_sections: ["warnings", "side_effects"], keywords: ["kidney"], literature: ["nsaid ace inhibitor"], not_about_medicines: false }
          : {
              summary: "Ibuprofen and lisinopril can both raise potassium.",
              medicines: [{ name: "ibuprofen", plain: "Both can raise potassium; the label warns of hyperkalemia.", cites: ["I1", "L1"] }],
              key_points: [{ text: "Dyspepsia occurs in 3% to 9%.", cites: ["L2"] }],
              comparison: null,
              questions: ["Should my potassium be checked if I use ibuprofen?"],
              gaps: []
            };
        return { content: [{ type: "text", text: JSON.stringify(reply) }], stopReason: "end_turn", inputTokens: 1, outputTokens: 1, model: "fake" };
      }
    };
    const a = await askMedicines({ sql, guard: PrivacyGuard.empty(), adapter, model: { provider: "fake", model: "fake" }, fetcher, get }, { question: "Can I take ibuprofen?" });
    expect(a.ok).toBe(true);
    expect(a.checkIssues).toEqual([]);
    expect(a.checkedAgainst).toEqual(["Lisinopril 10 mg"]);
    expect(a.facts.map((f) => f.title)).toEqual(["Ibuprofen + Lisinopril (in Lisinopril 10 mg)"]);
    expect(a.sources.map((s) => s.id)).toEqual(expect.arrayContaining(["I1", "L1", "L2", "P1", "T1", "T2"]));
    expect(calls.map((c) => c.purpose)).toEqual(["meds_plan", "meds_answer"]);
    expect(a.verdicts).toEqual([{ medicine: "ibuprofen", level: "caution", reasons: [{ level: "caution", text: "With Lisinopril 10 mg: both increase serum potassium.", factId: "I1" }], note: null }]);
    const sent = String(calls[1]!.messages[0]!.content);
    expect(sent).toContain("Drugs that increase serum potassium");
    expect(sent).toContain("hyperkalemia");
    expect(sent).toContain("collaborative meta-analysis");
    expect(sent).toContain("tired after each injection");
    expect(String(calls[0]!.messages[0]!.content)).not.toContain("tired"); // the planner gets names only
  });
});

describe("trial log form", () => {
  test("validates names and dates", () => {
    const f = new FormData();
    f.set("medicine", "Zepbound");
    f.set("started_on", "2026-03-01");
    f.set("stopped_on", "2026-02-01");
    expect(parseTrialForm(f)).toEqual({ ok: false, error: "The stop date is before the start date." });
    f.set("stopped_on", "2026-04-01");
    f.set("worked", "partly");
    expect(parseTrialForm(f)).toMatchObject({ ok: true, trial: { medicine: "Zepbound", worked: "partly", stopped_on: "2026-04-01" } });
  });
});
