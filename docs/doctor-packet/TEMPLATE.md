# Doctor Packet: template for team review

**Status:** draft for agreement before the build. Nothing here is built yet.
**Sample:** [`sample-packet-cardiology.pdf`](sample-packet-cardiology.pdf) is a full packet for a made-up patient. It shows the exact layout described below.

**What to review:**
- the PDF layout (§2);
- the ingredient lists (§4);
- the flag rules (§5);
- the normal-range table (§6);
- the open questions (§9).

Items marked **[Dr. Varun]** need his sign-off.

---

## 1. What it does

1. The person taps **Doctor Packet** in AyuOS.
2. They pick a doctor type:
   - **Cardiologist**
   - **Endocrinologist**
   - **Nephrologist**
   - **Pulmonologist**
   - **Primary care / GP**
3. They type a reason for the visit (optional, free text, up to 500 characters).
4. AyuOS builds the packet and offers a PDF download.

**How the work is split:**
- **Code collects the data and computes every flag.** Each doctor type has a fixed ingredient list in code. Code fetches those items, builds the tables, and computes the flags with the rules in §5.
- **AI only writes.** One API call with a fixed system prompt. It receives the finished bundle and writes two sections: *Key findings* and *Questions to ask*. It doesn't search the database, write SQL, or see anything outside the bundle.
- **Every number the AI writes is checked against the bundle** (§7) before the PDF is made.

## 2. PDF layout (fixed)

The sections always appear in this order. "Source" says who writes each one.

| # | Section | Source | Content and limits |
|---|---|---|---|
| — | **Header** | Code | Doctor type, name, age, sex, date prepared, and the data sources with their last-updated dates and the period covered |
| 1 | **Reason for visit** | The person | Their text, word for word. If left empty: "Not given." |
| 2 | **Key findings** | AI | 3–5 bullets, each one or two sentences. Each bullet must point to the bundle items it is based on (see §7). |
| 3 | **Flags needing attention** | Code | One line per flag (§5), ordered by type: urgent, persistent, worsening, never re-tested, latest out of range, wearable. Then a "Not on record" line listing ingredient tests with no result in the lookback period. |
| 4 | **Current medicines** | Code | Name, dose and instructions, start date, and prescriber if known. Marked "prescribed, not confirmed as taken". |
| 5 | **Questions to ask** | AI | 4–6 questions, written in the first person ("Should I…"), each tied to a flag, a finding or the reason for visit |
| 6 | **Urgent warning signs** | Code | (a) Anything urgent in the data (§5.6), or "None found in your records". (b) The fixed "seek emergency care if…" list for this doctor type **[Dr. Varun]**. |
| 7 | **Discuss this with your doctor** | Fixed text | "This packet was prepared by AyuOS from your own records. It is a summary to help your visit, not a diagnosis or treatment advice. Results may be incomplete or out of date; your doctor may have information that is not here. Don't start, stop or change any medicine based on this packet." |
| A | **Appendix: results** | Code | One table per group: test, then each result with its date, value, unit, the lab's range, and a flag mark. Newest first; at most 8 results per test. |
| B | **Appendix: wearables** | Code | The last 90 days against the 90 days before, per metric, with the range from §6 where one exists |
| C | **Appendix: medicine history** | Code | Every prescription in the lookback period plus any still active: start, stop or status, dose |
| D | **Appendix: background** | Code | Conditions (active, then resolved), allergies, family history, and report conclusions (§4) |

**Page target:**
- pages 1–2: sections 1–7;
- page 3 onwards: the appendix.

A footer on every page shows the page number, "Prepared by AyuOS on <date>" and "Not a diagnosis".

**Privacy:**
- The name and date of birth appear in the PDF header only. They are never sent to the AI, which follows AyuOS's existing privacy guard.
- The AI receives age, sex and the bundle.
- The reason-for-visit text goes through the same privacy redaction before it is sent.

## 3. Defaults

| Setting | Value |
|---|---|
| Lookback for labs, clinic vitals, reports and medicines | 3 years before the packet date |
| Wearables | the last 90 days, compared with the 90 days before |
| Sources | Hospital records (Epic), lab PDFs (confirmed results only), Oura, Whoop, Apple Health, Dexcom, FreeStyle Libre |
| Duplicates | A lab-PDF result that duplicates a hospital result (same test, same day, values within 1%) is shown once |
| Units | Values are compared only within the same unit; a test reported in two units is shown separately and isn't trended across them |

## 4. Ingredients per doctor type

### 4.0 In every packet

| Kind | Ingredients |
|---|---|
| Profile | Age, recorded sex; height and the latest weight/BMI |
| Conditions | All active conditions (the per-type lists below only decide which are **highlighted** at the top of Appendix D) |
| Allergies | All |
| Medicines | All current prescriptions (section 4); the medicine history is filtered by class per type (Appendix C) |
| Freshness | The date of the last hospital import and the last sync of each wearable |

**How tests are matched:** tests are matched by LOINC code, or by AyuOS's lab-name dictionary for PDFs. Tests marked † aren't in the lab-PDF dictionary yet, so today they are found only in hospital records. Adding them to `transform/lab-analytes.ts` is part of the build.

### 4.1 Cardiologist

| Kind | Ingredients |
|---|---|
| **Labs** | Total cholesterol, LDL (calculated or direct), HDL, triglycerides, non-HDL, ApoB, Lp(a), HbA1c, fasting glucose, creatinine, eGFR, potassium, sodium, hs-CRP, NT-proBNP / BNP †, troponin † (shown only if present), TSH, hemoglobin, ALT/AST (statin monitoring) |
| **Clinic vitals** | Blood pressure (systolic and diastolic), heart rate, weight, BMI |
| **Wearables** | Resting heart rate (Whoop) or lowest sleep heart rate (Oura); HRV (trend only, never flagged; SDNN and RMSSD are kept separate); nightly SpO2; steps per day; VO2 max (Oura); sleep duration |
| **Medicine classes** | Blood-pressure medicines (ACE inhibitors, ARBs, beta-blockers, calcium-channel blockers, diuretics); statins, ezetimibe and PCSK9 inhibitors; antiplatelets; anticoagulants; antiarrhythmics; nitrates; SGLT2 inhibitors; GLP-1 medicines; and medicines that can raise blood pressure (NSAIDs, decongestants) |
| **Conditions highlighted** | Hypertension (I10–I16), ischemic heart disease (I20–I25), atrial fibrillation/flutter (I48), heart failure (I50), lipid disorders (E78), diabetes and prediabetes (E08–E13, R73), stroke/TIA (I63, G45), CKD (N18), sleep apnea (G47.3), obesity (E66) |
| **Family history** | Heart attack or coronary disease (with age at onset), sudden cardiac death, cardiomyopathy, stroke, high cholesterol, hypertension |
| **Report conclusions** | ECG, echocardiogram, stress test, Holter/event monitor, coronary calcium score or CT angiogram, carotid ultrasound |

### 4.2 Endocrinologist

| Kind | Ingredients |
|---|---|
| **Labs** | HbA1c, fasting glucose, fasting insulin, C-peptide †, TSH, free T4, free T3, thyroid antibodies (TPO) †, lipid panel, creatinine, eGFR, urine albumin/creatinine ratio †, calcium, vitamin D (25-OH), PTH †, vitamin B12 (if on metformin), cortisol, testosterone (by sex and if present), ALT/AST |
| **Clinic vitals** | Weight, BMI, blood pressure |
| **Wearables** | **CGM summary** (Dexcom/Libre/Apple Health; duplicate feeds are counted once): mean glucose, GMI, time in range (70–180), time below 70 and below 54, time above 180 and above 250, variability (CV%), and days with data. Also fingerstick readings, weight trend, sleep duration and steps. |
| **Medicine classes** | Diabetes medicines (metformin, insulin, sulfonylureas, DPP-4 inhibitors, SGLT2 inhibitors, GLP-1 medicines, pioglitazone); thyroid medicines (levothyroxine, methimazole); steroids (prednisone and others: they affect glucose); statins; vitamin D and calcium; bisphosphonates; hormone therapy; **biotin** (it interferes with thyroid tests) |
| **Conditions highlighted** | Diabetes and prediabetes (E08–E13, R73), thyroid disorders (E00–E07), lipid disorders (E78), obesity (E66), vitamin D deficiency (E55), parathyroid (E20–E21), adrenal (E24–E27), PCOS (E28.2), osteoporosis (M80–M81) |
| **Family history** | Diabetes, thyroid disease, osteoporosis, endocrine tumours |
| **Report conclusions** | Thyroid ultrasound, DEXA bone density, diabetic eye exam (retinopathy) |

### 4.3 Nephrologist

| Kind | Ingredients |
|---|---|
| **Labs** | Creatinine, eGFR, cystatin C †, BUN, urine albumin/creatinine ratio †, urine protein/creatinine ratio †, urinalysis (protein, blood) †, potassium, sodium, chloride, bicarbonate, calcium, phosphorus, magnesium, PTH †, vitamin D, uric acid, hemoglobin, ferritin, transferrin saturation, albumin, HbA1c, lipid panel |
| **Clinic vitals** | Blood pressure, weight (for fluid changes), BMI |
| **Wearables** | Weight trend; CGM summary (if present); steps |
| **Medicine classes** | **All current medicines are listed** (kidney dosing applies to many). These are highlighted: NSAIDs, lithium, ACE inhibitors/ARBs, spironolactone and other potassium-raising drugs, potassium supplements, diuretics, metformin, SGLT2 inhibitors, proton-pump inhibitors, and contrast or nephrotoxic antibiotics in the history. |
| **Conditions highlighted** | CKD (N18), acute kidney injury (N17), kidney stones (N20), glomerular disease and nephrotic syndrome (N00–N08), hypertension (I10–I16), diabetes (E08–E13), electrolyte disorders (E87), anemia in CKD (D63.1), gout (M10), polycystic kidney (Q61) |
| **Family history** | Kidney disease, polycystic kidney disease, dialysis or transplant, diabetes, hypertension |
| **Report conclusions** | Kidney/renal ultrasound, kidney biopsy, CT abdomen (kidney findings) |

### 4.4 Pulmonologist

| Kind | Ingredients |
|---|---|
| **Labs** | Hemoglobin, blood eosinophils, total IgE †, alpha-1 antitrypsin †, bicarbonate, D-dimer † (shown only if present) |
| **Lung tests** | Spirometry: FEV1, FVC, FEV1/FVC † (from hospital records) |
| **Clinic vitals** | SpO2, respiratory rate, heart rate, weight, BMI |
| **Wearables** | Nightly SpO2 (average and the lowest nights); sleep respiratory rate; Oura breathing disturbance index (shown, never flagged: it's a provider score); resting heart rate; sleep duration and efficiency; steps |
| **Medicine classes** | Inhalers (SABA, LABA, LAMA, inhaled steroids); montelukast; oral steroid courses and antibiotics in the past year; and medicines with lung effects (beta-blockers, ACE inhibitors (cough), amiodarone, methotrexate, nitrofurantoin) |
| **Conditions highlighted** | Asthma (J45), COPD (J44), interstitial lung disease (J84), sleep apnea (G47.3), bronchiectasis (J47), pulmonary hypertension (I27), pulmonary embolism (I26), pneumonia in the past year (J12–J18), sarcoidosis (D86), smoking (F17, Z87.891) |
| **Family history** | Asthma, COPD, alpha-1 antitrypsin deficiency, lung cancer, interstitial lung disease |
| **Report conclusions** | Chest X-ray, chest CT, pulmonary function tests, sleep study, echocardiogram (pulmonary pressure) |

### 4.5 Primary care / GP

| Kind | Ingredients |
|---|---|
| **Labs** | Complete blood count (hemoglobin, WBC, platelets), HbA1c, fasting glucose, lipid panel, creatinine, eGFR, sodium, potassium, ALT, AST, TSH, vitamin D, vitamin B12, ferritin, urine albumin/creatinine ratio †, PSA (by sex and age, if present) |
| **Clinic vitals** | Blood pressure, heart rate, weight, BMI, temperature (latest) |
| **Wearables** | Sleep duration, steps, resting heart rate, nightly SpO2, CGM summary (if present) |
| **Medicine classes** | All current medicines; the full medicine history |
| **Conditions highlighted** | All active conditions |
| **Family history** | All |
| **Report conclusions** | The 5 most recent report conclusions of any kind; vaccinations from the last 10 years |

## 5. Flag rules (computed in code)

These rules apply to any test with a numeric value and a range.
- **The range** is the lab's own printed range for that result. If the lab gave none, the §6 table is used. If neither exists, nothing is flagged and the result is shown as "no range".
- **A series** means one test, in one unit, inside the lookback period, newest last, with duplicates removed.

| # | Flag | Rule | Example line in the PDF |
|---|---|---|---|
| 5.1 | **Latest out of range** | The most recent result is above or below its range | "HbA1c 6.0% on 14 Feb 2026 (range 4.0–5.6)" |
| 5.2 | **Persistent** | The last 3 or more results are all out of range on the same side | "LDL above range on all 4 results since Mar 2024; latest 164 mg/dL" |
| 5.3 | **Never re-tested** | A result was out of range, no later result exists for the test, and it is more than **6 months** old **[Dr. Varun: 6 months?]** | "hs-CRP 3.8 mg/L on 5 Nov 2024 (range 0–3.0); not rechecked since" |
| 5.4 | **Worsening** | The last 3 or more results each moved further from the range than the one before, and the latest is out of range. Distance is measured from the nearest range limit, as a fraction of the range width | "LDL rising at each test: 142 → 151 → 158 → 164 mg/dL" |
| 5.5 | **Wearable out of range** | The 90-day summary (§6) is outside its range | "Sleep averaged 6 h 12 min a night over 90 days (range 7–9 h)" |
| 5.6 | **Urgent** | Any of these: a result the lab marked critical (HH/LL); clinic BP of 180/120 or higher in the last 30 days; 90-day average nightly SpO2 below 90%; CGM time below 54 mg/dL of 4% or more; eGFR below 15 or potassium above 6.0 in the latest result **[Dr. Varun]** | "Potassium 6.3 mmol/L on 2 Dec 2026, marked critical by the lab" |

**De-duplication:**
- When a test qualifies for several flags, it gets one line naming all of them, e.g. "Persistent, worsening".
- "Latest out of range" is shown only when no stronger flag applies.

**Not on record:** ingredient tests for the chosen doctor type with no result in the lookback period are listed by name on one line. These are facts, not advice; the AI may turn them into a question.

## 6. Normal-range table for readings without a range (code, v1)

Proposed values. **[Dr. Varun]** to confirm or change them. This applies to adults only; sex and age variations are open (§9).

| Reading | Normal range | Flag when | Basis |
|---|---|---|---|
| Clinic blood pressure | < 130 / < 80 mmHg | Systolic ≥ 130 or diastolic ≥ 80 (persistent rule applies) | ACC/AHA 2017 stage 1 |
| Clinic heart rate | 60–100 bpm | outside | Adult resting |
| Clinic respiratory rate | 12–20 /min | outside | Adult resting |
| Clinic SpO2 | ≥ 95% | < 95% | |
| Body temperature | 36.1–37.2 °C | outside | |
| BMI | 18.5–24.9 (or 18.5–22.9 Asian cut-off: **open**) | outside | WHO |
| Wearable resting / lowest sleep HR (90-day mean) | 40–100 bpm | outside (wide, to avoid flagging fit people) | |
| Wearable nightly SpO2 (90-day mean) | ≥ 95% | < 95%, or more than 20% of nights below 92% | |
| Sleep respiratory rate (90-day mean) | 12–20 /min | outside | |
| Sleep duration (90-day mean, main sleep) | 7–9 h | outside | AASM adult |
| CGM time in range 70–180 | > 70% | ≤ 70% | International consensus (2019), for people with diabetes |
| CGM time below 70 / below 54 | < 4% / < 1% | at or above | same |
| CGM time above 180 / above 250 | < 25% / < 5% | at or above | same |
| CGM variability (CV) | ≤ 36% | above | same |
| Steps, HRV, VO2 max, provider scores | — | **never flagged**; shown as a trend only | No agreed range, or proprietary |

The CGM targets are for people with diabetes. For someone without a diabetes diagnosis, whether to show CGM ranges at all is open (§9).

## 7. The AI step

**One call:**
- a fixed system prompt (one per doctor type, the same apart from the doctor name);
- the bundle as JSON;
- the output as JSON.

**What the bundle contains:**
- the doctor type and the reason for visit (redacted);
- age and sex;
- the active conditions;
- the current medicines;
- the flags as structured items, each with an `id`;
- the latest value of each ingredient test, with its date and range;
- the wearable summaries;
- the "not on record" list;
- family history;
- report conclusions.

The bundle doesn't contain the full appendix history. It contains the series behind each flag.

**Output:**
```json
{
  "key_findings": [{ "text": "...", "refs": ["flag:ldl", "lab:hba1c"] }],
  "questions":    [{ "text": "...", "refs": ["flag:bp", "reason"] }]
}
```

**Rules in the system prompt:**
- Use only the bundle.
- Don't diagnose, don't recommend starting, stopping or changing medicines, and don't give doses.
- Every number must be copied from the bundle.
- Use plain language at about an 8th-grade reading level.
- 3–5 findings and 4–6 questions.

**Number check (in code, tested):**
1. Pull every number from the AI text: integers, decimals, ranges, percentages, blood pressures such as "144/90", and dates.
2. Each one must match a value in the bundle, after normalising formatting: "6.0" matches 6, "1,000" matches 1000, and a date may be written in any format but must be the same date.
3. Each `refs` id must exist in the bundle.
4. On a failure, retry once with the error.
5. If it fails again, the packet is made without the AI sections. Key findings is replaced by the flag lines, and the questions by a fixed per-type list. The PDF says this happened.

Tests: a set of bundles with planted wrong numbers, a wrong unit, a wrong date and a made-up reference must all be caught.

## 8. Known data limits (affect what the packet can show)

- **Home blood pressure:** no source today. Apple Health import reads only heart rate, respiratory rate, SpO2, weight and height. BP comes from clinic vitals only.
- **Medicines are not coded.** Epic medicines come as names without RxNorm codes, so medicine classes (§4) must be matched by a name list in code. That list needs review **[Dr. Varun]**.
- **"Current medicines" means prescribed and still marked active.** There's no record of whether they're actually taken. MedicationStatement entries are used when the hospital sends them.
- **Hospital data is a snapshot.** It's as of the last import (no background refresh). The header shows the import date.
- **Some tests aren't read from PDFs yet** (marked †). Adding them is part of the build.
- **Reference ranges come from the lab.** Different labs' ranges can differ; each result keeps its own.

## 9. Open questions for the team

1. **Never re-tested:** is 6 months the right wait before flagging?
2. **Urgent triggers (§5.6):** are the triggers and thresholds right? Is the per-type "seek emergency care if…" list (to be written with Dr. Varun) wanted on every packet, even when nothing urgent is found?
3. **BMI cut-off:** WHO (25) or Asian (23)?
4. **CGM without a diabetes diagnosis:** show the CGM summary without ranges, or not at all?
5. **Sex- and age-specific ranges** in §6: needed in v1?
6. **Number of results per test** in the appendix: 8, or all within 3 years?
7. **Language:** English only in v1?
8. **Model for the AI step:** OpenAI or Anthropic, through AyuOS's existing gateway.
9. **Review set:** 5–10 test profiles. Synthetic profiles (from `agent/eval/synth/`) or real, consented ones?

## 10. Done means (from the proposal)

- The button, doctor pick, optional text box and PDF download work in the app.
- The packet follows the fixed layout, with the tables and flags computed by code.
- The number check is in place and tested.
- Dr. Varun has reviewed the ingredient lists for all 5 types.
- Packets have been generated for 5–10 test profiles and reviewed by Dr. Varun with two questions: "Is anything wrong or misleading?" and "Would this help in a real visit?"
