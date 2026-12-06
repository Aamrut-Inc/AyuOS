# Data Retrieval Layer — Full Reference

How AyuOS pulls health data in: hospital records (Epic FHIR), wearables (Oura, Whoop), Apple Health exports, and lab report PDFs. Written so a cold-start engineer or agent has the full picture without re-deriving it from the code. Paths are relative to the repo root.

---

## 1. What this layer does

A person's health data is scattered across systems with different shapes, scales and auth models:

- **Hospital records** live in EHRs (Epic) behind SMART-on-FHIR OAuth, as FHIR resources. Low frequency, high semantic complexity (coded values, units, reference ranges).
- **Wearables** live in vendor clouds (Oura, Whoop, Dexcom CGM) behind their own OAuth. High frequency, mostly a number + timestamp + unit, and each vendor defines "the same" metric differently.
- **Apple Health** arrives as an `export.zip` the user uploads.
- **Lab report PDFs** are uploaded and read on-device.

Everything lands in **one local Postgres database** (embedded, no Docker) on the user's Mac. Nothing is sent to an AyuOS server.

The code keeps a strict **extract → transform → load** boundary:
- `extract/` talks to the outside world (Epic, Oura, Whoop, files); no knowledge of AyuOS's schema.
- `transform/` maps external shapes into AyuOS's tables.
- `load/` is the only code that writes to the database.
- `app/` orchestrates (web UI, scheduler, OAuth callbacks); `cli/` has command-line equivalents.

---

## 2. Runtime

- **Background app** (`app/server.ts`), installed as a launchd login agent by `scripts/install-agent.sh` (runs a copy from `~/Library/Application Support/AyuOS/app`, since macOS blocks background reads of Desktop/Documents). Serves the UI at `http://127.0.0.1:3000`, runs the scheduler, and answers wearable OAuth callbacks on `localhost:8000`.
- **Database** (`load/db-server.ts`): Postgres 17 from the `@embedded-postgres/*` npm binaries, started by the app with `pg_ctl` as a plain local process. `127.0.0.1:5435`, data in `~/Library/Application Support/AyuOS/data/postgres`, timezone UTC, random per-install password in the macOS Keychain (service "AyuOS", account "database-password"). `DATABASE_URL` overrides it with an external Postgres.
- **AyuOS.app** (`mac/`): Swift window + menu-bar status over the same local UI.
- **Scheduler** (`app/scheduler.ts`): interval jobs, catch-up after wake (a gap between 30s ticks means the process was suspended), waits for the network, retries failures with backoff (1, 2, 4 … 30 min). Every run (scheduled or manual) is logged in `ops.sync_runs`.
- **Secrets**: `shared/keychain.ts` (Keychain) and `shared/crypto.ts` (AES-256-GCM for OAuth tokens stored in the database).

---

## 3. Sources

### 3a. Hospital records (Epic FHIR)

- **Connecting:** the user picks a health system from `extract/ehr/epic-endpoints.json` (Epic's public directory, bundled; refresh with `bun scripts/update-epic-endpoints.ts`). Before sending them to MyChart, `extract/ehr/auth/check-client.ts` asks that hospital's authorize endpoint (no login) whether it knows the app's client ID. Connected hospitals are in `ops.ehr_connections`; each gets its own Sync button.
- **App registration:** Open Epic app "AyuOS Full Record". Production client ID `FHIR_CLIENT_ID`, sandbox `FHIR_SANDBOX_CLIENT_ID`. Redirect URI `FHIR_REDIRECT_URI` = `https://ishaan-netizen.github.io/ayuos-callback/`, a static forwarding page (repo `ishaan-netizen/ayuos-callback`) that bounces the browser to the app listening on `http://127.0.0.1:8765` (`callbackListenUri`). SMART v2 scopes, public client with PKCE.
- **Import** (`extract/ehr/sync.ts`): a one-time full-history pull per login (Epic's token lasts ~1 hour and the user chose not to use refresh tokens). Every default resource type (`extract/ehr/config.ts`: Patient, AllergyIntolerance, CarePlan, CareTeam, Condition, Device, DiagnosticReport, DocumentReference, Encounter, FamilyMemberHistory, Goal, Immunization, MedicationRequest, MedicationStatement, Observation, Procedure, QuestionnaireResponse, ServiceRequest, Specimen); for each, one uncategorized search plus one per category (20 Observation categories, 4 Condition, clinical-note), de-duplicated. 400/403/404/422 = "not offered here", skipped; 401/429/5xx fail the run.
- **Attachments** (`extract/ehr/fhir/attachments.ts`): DocumentReference/DiagnosticReport files are downloaded in the same session (they need the token), stored content-addressed under the data dir, recorded in `clinical.fhir_attachments`.
- **Storage:** raw resources in `clinical.fhir_resources` (append-only versions, `is_current`, content hash); `transform/run.ts` maps Patient, Observation, Immunization, DiagnosticReport, DocumentReference, Procedure, Condition, MedicationRequest, AllergyIntolerance, Encounter into typed `clinical.*` tables. Other types stay raw.

### 3b. Wearables (Oura, Whoop)

- **Connecting:** `/connect/oura|whoop` → provider login → `http://localhost:8000/api/v1/oauth/<provider>/callback` (the URI registered in both developer consoles; served by `app/wearable-callback.ts`) → code exchanged with the team's client credentials, entered once on `/setup/wearables` and kept in the Keychain (`OURA_*`/`WHOOP_*` in `.env` still work as a fallback). Tokens in `ops.wearable_connections`, encrypted.
- **Sync** (`extract/wearables/sync.ts`), per provider every 30 min and after wake. Every data type has its own resume point (`ops.wearable_sync_state`) and is fetched from `resume point − 3 days` (first time: 10 years) to now, so a newly supported type downloads its full history and one failing type doesn't hold the others back. 403/404, or a 401 that persists with a freshly renewed token (data type not shared by the user), = not available for this account, skipped.
- **Token refresh** happens under a row lock (`load/wearable-connections.ts`), because Oura and Whoop rotate refresh tokens and revoke the whole login if one is replayed. A refused refresh marks the connection `needs_reconnect` (shown on the home page).
- **What's fetched — every data endpoint of both APIs** (Oura API v2 spec 1.42, Whoop API v2):
  - Oura (`extract/wearables/oura.ts`): daily_activity, daily_sleep, daily_readiness, daily_spo2, daily_stress, daily_resilience, daily_cardiovascular_age, vO2_max, sleep (sessions), sleep_time, workout, session, enhanced_tag, tag, rest_mode_period, heartrate and ring_battery_level (30-day request chunks), ring_configuration, personal_info.
  - Whoop (`extract/wearables/whoop.ts`): cycle, recovery, sleep, workout, profile, body_measurement.
- **Storage:**
  - `wearables.records`: every document exactly as sent, versioned like `clinical.fhir_resources` (unchanged = skipped, changed = new current version). Not kept for the dense series (heartrate, ring_battery_level), whose every field is a reading. Views: `wearables.oura_sleep`, `wearables.whoop_sleep`, `wearables.workouts`.
  - `timeseries.readings` (partitioned by month; key = user, metric, ts, provider): every numeric value, with `context` qualifying it (heart-rate sample source, sleep type, workout sport, stress summary, ...). Names the old wearables backend used are unchanged, so history is continuous (steps, energy, heart_rate, heart_rate_variability_sdnn/rmssd, oxygen_saturation, ...). Added: scores and contributors (sleep_score, readiness_score, activity_score, `*_contributor_*`, recovery_score, strain, resilience_level), sleep sessions (sleep_*_duration, sleep_efficiency, sleep_respiratory_rate, sleep_performance, sleep_need_*, ...), sleep_stage (5-min hypnogram: 1 deep, 2 light, 3 REM, 4 awake) and sleep_movement, MET (1-min) and activity_class (5-min), workout_* and session_*, ring_battery_level, optimal bedtime. Durations are in seconds, energy in kcal (Whoop kJ converted).
  - Single local user, id `AYUOS_USER_ID`.

### 3b-2. Dexcom CGM

Same machinery as Oura/Whoop (connect, Keychain credentials, encrypted rotating tokens under the row lock, per-type resume points, 3-day overlap, 30-min schedule plus wake catch-up). Adapter: `extract/wearables/dexcom.ts`, API v3 (developer.dexcom.com, read 2026-12-02).

- **Region:** each region has its own host (US `api.dexcom.com`, outside US `api.dexcom.eu`, Japan `api.dexcom.jp`, sandbox `sandbox-api.dexcom.com`), picked on `/setup/wearables` (Keychain `dexcom-region`, `.env` `DEXCOM_REGION` fallback). A login belongs to its region; changing region means reconnecting. The network guard allows all four hosts.
- **OAuth:** `/v3/oauth2/login`, scope `offline_access` (the only one; grants everything), redirect URI `http://localhost:8000/api/v1/oauth/dexcom/callback`, which must be registered in Dexcom's app management. Access tokens last 2 h; refresh tokens are single-use (rotated) and valid up to a year.
- **Fetched:** `egvs`, `events`, `calibrations`, `alerts` (windowed), `devices` (snapshot). Windows are at most 29 days (Dexcom answers 400 above 30). Before fetching, `/dataRange` says where each kind's data starts, so a first sync asks only for months that have data, and a kind with no data is not requested.
- **Timestamps:** Dexcom writes UTC without a `Z` (`2026-10-16T22:15:03`); `dexcomUtc()` reads them as UTC, never local time. `systemTime` is used (device UTC, may drift slightly).
- **Readings:** `cgm_glucose` (mg/dL, context = trend arrow), `cgm_glucose_trend_rate` (mg/dL/min), `blood_glucose` (fingersticks: context `fingerstick_calibration` or `fingerstick_logged`), `carbs_intake` (g), `insulin_dose` (units, context fastActing/longActing). Deleted events are skipped. Glucose is always stored in mg/dL (mmol/L × 18.0156).
- **Documents:** events, calibrations, alerts, devices in `wearables.records`; EGVs are readings only (dense, like Oura heart rate).
- **Why `cgm_glucose` and not `glucose`:** a CGM measures interstitial fluid, which lags blood by ~5-15 min and differs from lab/fingerstick values. Separate names (and `comparable_group` in the agent catalog) stop those being compared or merged.
- **Delay:** mobile-app data reaches the API 1 h after upload in the US and 3 h elsewhere; the 3-day overlap catches it.
- **Limits:** Limited Access apps can authorize 5 users; more needs Dexcom's approval (partnership / data licensing). Out-of-range sensor values (below 40 / above 400 mg/dL) come with no value and are not stored.

### 3c. Apple Health

`export.zip` dropped on the home page → `extract/apple-health/parse-vitals.ts` → `timeseries.readings` (source `apple_health`).

- Vitals (heart rate, SpO2, respiratory rate, weight, height) from `export_cda.xml`.
- Glucose from `export.xml` (`HKQuantityTypeIdentifierBloodGlucose`), read as a stream because the file can be gigabytes. Values written by CGM apps (Dexcom, Libre, Stelo, Lingo, Guardian, Eversense, xDrip, Juggluco…, matched on the app name) become `cgm_glucose`, others `blood_glucose`; `context` holds the app name; Apple's `mmol<180.155…>/L` is converted to mg/dL. (FreeStyle Libre: see 3c-2; the LibreLink app often doesn't write to Apple Health.)

### 3c-1. FreeStyle Libre (LibreLinkUp)

Abbott has no public API. AyuOS logs in as a **LibreLinkUp follower** of the user (LibreLink app → Share → Connected Apps → LibreLinkUp), using the unofficial API the LibreLinkUp Android app uses (as in the open-source Nightscout LibreLink Up uploader). Abbott can change it without notice. Code: `extract/libre/linkup.ts` (client, parsing), `linkup-sync.ts` (connection, sync), `linkup-hosts.ts` (allowed hosts); home-page card → `/connect/libre`; job `wearables-libre` every 30 min.

- **Login:** `POST /llu/auth/login` on `api.libreview.io`, which may redirect to `api-<region>.libreview.io`. Headers `product: llu.android`, `version: 4.16.0` (Abbott refuses old versions; bump if logins fail). Data calls send `Authorization: Bearer <ticket>` and `account-id: sha256(user.id)`. The password is not stored; the ticket (months) is encrypted in `ops.wearable_connections` (provider `libre`; `provider_user_id` = followed patientId; region/account id/name as JSON in `scope`) and renewed from every response's `ticket`. 401/403 or a pending terms step → `needs_reconnect`.
- **Data:** `/llu/connections/{patientId}/graph` (last 12 h of sensor readings + the live value) and `/logbook` (~2 weeks of scans/alarms) → `cgm_glucose`, context `historic` / `current` / `logbook`, `source_device` `LibreLinkUp`. `FactoryTimestamp` (UTC) → `ts`, `Timestamp` (phone local) → `source_local_ts`, both truncated to the minute so a reading that also arrives by CSV is the same row.
- **Gaps:** nothing older than 12 h is reachable; the sync result records `gapHours` when the Mac was off longer. The LibreView CSV fills history and gaps.

### 3c-2. FreeStyle Libre (LibreView CSV)

Libre has no public API, and the LibreLink app doesn't write to Apple Health for many users. The LibreView CSV (libreview.com → Glucose History → Download glucose data) dropped on the home page → `extract/libre/parse-csv.ts` + `import.ts` → `timeseries.readings` (source `libre`, `source_device` = Device column). Also `bun run cli/import-libre.ts <file.csv> [--zone <IANA zone>]`.

- **Readings:** `cgm_glucose` (context `historic` = automatic every 15 min / 5 on Libre 3, or `scan`; historic wins when both share a minute), `blood_glucose` (reader strip, context `fingerstick`), `blood_ketone` (mmol/L), `insulin_dose` (context fastActing/longActing, as Dexcom), `carbs_intake` (g). Meal/Correction/User Change insulin (a breakdown of the rapid-acting dose) and carb servings are skipped. LO/HI are skipped. Glucose in mmol/L is converted to mg/dL.
- **Time:** "Device Timestamp" is the phone's wall-clock time with no zone, and nothing else knows the phone's zone (`agent.tz_history` comes from Oura/Whoop, which may be set to another zone). The person picks the zone at upload (default: the Mac's; CLI `--zone`), and every time is read in it, DST-aware. The device time is kept in `timeseries.readings.source_local_ts`.
- **Date order:** MM-DD-YYYY (US) vs DD-MM-YYYY is read off the data (any day > 12); if every row is ambiguous, AM/PM times mean US. English headers only.
- A re-upload replaces every `libre` row whose `source_local_ts` falls in the new file's span, so overlapping exports, or the same file uploaded with a different zone, leave no duplicates.

### 3d. Lab report PDFs

Uploaded → `extract/lab-pdf/pdf-text.swift` (PDFKit text layer; Vision OCR for scanned pages) → `transform/lab-results.ts` (row parser, analyte dictionary with suggested LOINC codes, collection date) → `labs.documents` / `labs.results`. Only rows a human confirmed on the review page (`status = 'confirmed'`) are real data.

---

## 4. Database schemas

- `clinical` — FHIR raw store + typed tables + `fhir_attachments`.
- `timeseries` — `readings`.
- `labs` — `documents`, `results`.
- `wearables` — `records` (every Oura/Whoop document) and views over it.
- `ops` — `sync_runs` (run log), `ehr_connections`, `wearable_connections`, `wearable_sync_state` (per-type resume points).

Migrations: `load/migrations/*.sql`, idempotent, applied by `bun run migrate` and on every install. Tests (`bun test`) use a separate `ayuos_test` database.

---

## 5. Lessons learned

**Epic:**
- Observation searches are rejected without a `category`; fetching a single category silently missed labs and vitals. Condition and DocumentReference also split by category.
- Newer Epic apps match the redirect URI **exactly** (`/callback` appended → `error=4` after MyChart login). Production apps require an https redirect URI, hence the forwarding page.
- Once an app is marked **Ready** it can't be edited; APIs must be chosen up front. Prefer `.Search` APIs (a `.Read` API can only fetch one known record).
- "Automatic Client Distribution: USCDI v3" rolls the app out to hundreds of Epic customers without asking each; reach varies by organization and over time. `scripts/check-epic-client.sh` (or the in-app check) tells whether a hospital has it — verified against known-good and made-up client IDs.
- Stanford's production endpoint (`sfd.stanfordmed.org`) refuses connections from outside the US (network-level, unrelated to Epic's "Keys enabled").
- SMART `aud` (the exact FHIR base URL) is required on the authorize request.

**Wearables:**
- Oura and Whoop rotate refresh tokens; concurrent refreshes with the same token killed a Whoop connection (Aug 2026). Hence the row lock.
- Whoop's refresh request must restate `scope=offline`; Whoop validates redirect URI and scopes *before* login (so a wrong value fails immediately), while `request_forbidden` *after* login is an account-level restriction at Whoop.
- Oura caps `heartrate` requests at 30 days; sources repeat readings at chunk boundaries, so batches are de-duplicated before upsert.
- Oura and Whoop define overlapping metrics differently (e.g. HRV is SDNN on Oura, RMSSD on Whoop) — kept as distinct metric types.

**Storage:**
- Binding a JSON string to `::jsonb` stores a JSON *string*; use `::text::jsonb`. (All earlier FHIR rows were stored as strings and were repaired.)
- Date-only FHIR values are pinned to UTC midnight; the database runs in UTC.
- A full disk wedges everything; the home page warns below 5 GB free.

---

## 6. Limitations

- Hospital records are a manual, one-time pull per login (no background refresh) by design.
- Wearable app credentials are shared with each teammate, who pastes them into the app (team-only for now); a hosted token broker is the path for outside users. Oura/Whoop developer apps are capped (~10 users) until approved.
- Oura, Whoop and Dexcom are implemented directly; others (Garmin, Fitbit, …) need their own fetchers and developer registrations.
- FreeStyle Libre has no public API: live data comes through LibreLinkUp's unofficial API (can break without notice; only the last 12 h), history through LibreView CSV uploads. Dexcom data is 1-3 h behind real time (Dexcom's API delay), and a Dexcom user who also uploads Apple Health may have the same CGM values under both `dexcom` and `apple_health`.
- Apple Health is upload-only (automatic sync would need an iPhone app).
- macOS only.
