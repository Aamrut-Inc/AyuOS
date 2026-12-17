// Drug-name normalisation shared by the loaders and the lookup.
//
// RxNorm uses US names (acetaminophen, albuterol); the BNF uses UK/INN names
// (paracetamol, salbutamol). Both spellings are tried, so an ingredient from
// RxNorm finds its BNF entry and the other way round.

export function normName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ﬁ/g, "fi")
    .replace(/ﬂ/g, "fl")
    .replace(/[’']/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

// US (RxNorm) -> UK (BNF) names that differ. Not exhaustive: the common ones.
const US_TO_UK: Record<string, string> = {
  acetaminophen: "paracetamol",
  albuterol: "salbutamol",
  levalbuterol: "levosalbutamol",
  epinephrine: "adrenaline",
  norepinephrine: "noradrenaline",
  cyclosporine: "ciclosporin",
  nitroglycerin: "glyceryl trinitrate",
  meperidine: "pethidine",
  glyburide: "glibenclamide",
  "valproic acid": "valproate",
  "divalproex sodium": "valproate",
  "sodium valproate": "valproate",
  rifampin: "rifampicin",
  "cromolyn": "sodium cromoglicate",
  "cromolyn sodium": "sodium cromoglicate",
  dicyclomine: "dicycloverine",
  "mesalamine": "mesalazine",
  "isoproterenol": "isoprenaline",
  "metaproterenol": "orciprenaline",
  "conjugated estrogens": "conjugated oestrogens",
  "cholestyramine": "colestyramine",
  "amphetamine": "amfetamine",
  "dextroamphetamine": "dexamfetamine",
  "methamphetamine": "metamfetamine",
  "chlorpheniramine": "chlorphenamine",
  "dexchlorpheniramine": "dexchlorphenamine",
  "sennosides": "senna",
  "docusate": "docusate sodium",
  "ethacrynic acid": "etacrynic acid",
  "oxtriphylline": "choline theophyllinate",
  "beclomethasone": "beclometasone",
  "zoledronic acid": "zoledronate",
  "alendronate": "alendronic acid",
  "ibandronate": "ibandronic acid"
};

const UK_TO_US: Record<string, string> = Object.fromEntries(
  Object.entries(US_TO_UK).filter(([us, uk]) => us !== uk).map(([us, uk]) => [uk, us])
);

// Every spelling worth trying for one ingredient name, lower case.
export function nameVariants(name: string): string[] {
  const n = normName(name);
  const out = new Set<string>([n]);
  if (US_TO_UK[n]) out.add(US_TO_UK[n]);
  if (UK_TO_US[n]) out.add(UK_TO_US[n]);
  // Salt forms: "metformin hydrochloride" -> "metformin".
  const bare = n.replace(/\b(hydrochloride|hcl|hydrobromide|sodium|potassium|calcium|magnesium|maleate|mesylate|mesilate|besylate|besilate|tartrate|succinate|citrate|sulfate|sulphate|phosphate|acetate|fumarate|bromide|chloride|monohydrate|dihydrate|anhydrous)\b/g, "").replace(/\s+/g, " ").trim();
  if (bare && bare !== n) {
    out.add(bare);
    if (US_TO_UK[bare]) out.add(US_TO_UK[bare]);
    if (UK_TO_US[bare]) out.add(UK_TO_US[bare]);
  }
  return [...out];
}

// The display form used in answers: first letter capital.
export function displayName(name: string): string {
  return name ? name[0]!.toUpperCase() + name.slice(1) : name;
}

// Postgres array literal ('{"a","b"}'). Bun's sql() expands lists for IN and
// bulk inserts, but sends a JS array inside a row object as plain text.
export function pgTextArray(items: string[]): string {
  return `{${items.map((s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
}
