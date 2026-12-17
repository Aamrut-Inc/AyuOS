-- Medications module: interaction reference data (BNF, DDInter), the RxNorm
-- lookup cache, and the person's medicine trial log.
--
-- Reference data is loaded by hand (cli/load-meds-sources.ts) from files kept
-- out of git (extract/bnf/.data, extract/ddinter/.data). Each source's rows
-- carry its name, so a source can be reloaded or dropped on its own.

CREATE SCHEMA IF NOT EXISTS meds;

CREATE TABLE IF NOT EXISTS meds.sources (
  source     TEXT PRIMARY KEY,          -- 'bnf', 'ddinter'
  title      TEXT NOT NULL,             -- e.g. 'BNF 82 (September 2021)'
  loaded_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  detail     JSONB
);

-- One row per interaction statement (BNF bullet, DDInter pair). BNF lists
-- each interaction under both parties; the loader keeps one copy.
CREATE TABLE IF NOT EXISTS meds.interactions (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source     TEXT NOT NULL REFERENCES meds.sources(source) ON DELETE CASCADE,
  text       TEXT NOT NULL,             -- the statement as printed
  effect     TEXT,
  action     TEXT,                      -- prescriber advice ("Avoid.", "Adjust dose.")
  severity   TEXT CHECK (severity IN ('Severe', 'Moderate', 'Mild', 'Unknown')),
  evidence   TEXT,                      -- BNF: Study / Anecdotal / Theoretical
  page       INT,                       -- BNF page, for citing
  UNIQUE (source, text)
);

-- The drugs and drug classes each statement names. A class entity with
-- members applies only to those members ("antiepileptics (phenytoin)").
CREATE TABLE IF NOT EXISTS meds.interaction_entities (
  interaction_id BIGINT NOT NULL REFERENCES meds.interactions(id) ON DELETE CASCADE,
  position   INT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('drug', 'class')),
  name       TEXT NOT NULL,             -- lower case
  members    TEXT[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (interaction_id, position)
);
CREATE INDEX IF NOT EXISTS interaction_entities_name_idx ON meds.interaction_entities (name);
CREATE INDEX IF NOT EXISTS interaction_entities_members_idx ON meds.interaction_entities USING gin (members);

-- Which class a drug belongs to ("ibuprofen" -> "nsaids"), from BNF redirects
-- and from the member lists printed in the statements.
CREATE TABLE IF NOT EXISTS meds.class_members (
  source     TEXT NOT NULL REFERENCES meds.sources(source) ON DELETE CASCADE,
  class_name TEXT NOT NULL,
  member     TEXT NOT NULL,
  PRIMARY KEY (source, class_name, member)
);
CREATE INDEX IF NOT EXISTS class_members_member_idx ON meds.class_members (member);

-- BNF shared-effect tables (e.g. TABLE 16, drugs that increase serum
-- potassium): two drugs in the same table add to the same risk.
CREATE TABLE IF NOT EXISTS meds.effect_tables (
  source     TEXT NOT NULL REFERENCES meds.sources(source) ON DELETE CASCADE,
  table_no   INT NOT NULL,
  title      TEXT NOT NULL,
  intro      TEXT,
  page       INT,
  PRIMARY KEY (source, table_no)
);
CREATE TABLE IF NOT EXISTS meds.effect_table_members (
  source     TEXT NOT NULL,
  table_no   INT NOT NULL,
  member     TEXT NOT NULL,             -- lower case
  PRIMARY KEY (source, table_no, member),
  FOREIGN KEY (source, table_no) REFERENCES meds.effect_tables(source, table_no) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS effect_table_members_member_idx ON meds.effect_table_members (member);

-- General notes printed under an entry ("Amiodarone has a long half-life…").
CREATE TABLE IF NOT EXISTS meds.notes (
  source     TEXT NOT NULL REFERENCES meds.sources(source) ON DELETE CASCADE,
  entry      TEXT NOT NULL,             -- lower case
  text       TEXT NOT NULL,
  page       INT,
  PRIMARY KEY (source, entry, text)
);

-- RxNorm lookups (rxnav.nlm.nih.gov), cached so a name is looked up once.
CREATE TABLE IF NOT EXISTS meds.rxnorm_cache (
  query        TEXT PRIMARY KEY,        -- lower-cased name, or 'rxcui:<code>'
  rxcui        TEXT,
  matched_name TEXT,
  ingredients  JSONB NOT NULL DEFAULT '[]', -- [{rxcui, name}]
  status       TEXT NOT NULL CHECK (status IN ('matched', 'unmatched')),
  looked_up_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Medicines the person tried, with how it went (not in hospital records).
CREATE TABLE IF NOT EXISTS meds.trial_log (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  medicine     TEXT NOT NULL,
  dose         TEXT,
  started_on   DATE,
  stopped_on   DATE,
  worked       TEXT CHECK (worked IN ('yes', 'partly', 'no', 'unsure')),
  side_effects TEXT,
  notes        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Names that RxNorm or no interaction source recognised, for the coverage list.
CREATE TABLE IF NOT EXISTS meds.unmatched (
  name       TEXT NOT NULL,             -- lower case
  reason     TEXT NOT NULL CHECK (reason IN ('rxnorm', 'no_interaction_data')),
  first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen_count INT NOT NULL DEFAULT 1,
  PRIMARY KEY (name, reason)
);

-- Tables whose text points to another ("concurrent use of drugs with
-- antiplatelet effects (see table of drugs with antiplatelet effects) might
-- also increase this risk"): a drug from each adds to the same risk.
CREATE TABLE IF NOT EXISTS meds.effect_table_links (
  source     TEXT NOT NULL,
  table_no   INT NOT NULL,
  linked_no  INT NOT NULL,
  PRIMARY KEY (source, table_no, linked_no),
  FOREIGN KEY (source, table_no) REFERENCES meds.effect_tables(source, table_no) ON DELETE CASCADE
);

-- Repair rows written before the ::text::jsonb fix (stored as a JSON string).
UPDATE meds.rxnorm_cache SET ingredients = (ingredients #>> '{}')::jsonb WHERE jsonb_typeof(ingredients) = 'string';
UPDATE meds.sources SET detail = (detail #>> '{}')::jsonb WHERE jsonb_typeof(detail) = 'string';
