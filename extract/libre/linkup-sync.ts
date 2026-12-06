import { SQL } from "bun";
import type { PostgresConfig } from "../../load/config";
import { TimeseriesStore } from "../../load/timeseries";
import { decryptSecret, encryptSecret } from "../../shared/crypto";
import { ReconnectRequiredError } from "../wearables/oauth";
import type { WearableReading } from "../wearables/readings";
import { LIBRE_PROVIDER } from "./import";
import { linkUpGet, readingsFromLinkUp, type LinkUpPatient, type LinkUpSession } from "./linkup";
import { isLinkUpRegion } from "./linkup-hosts";

// The LibreLinkUp login lives in ops.wearable_connections as provider
// "libre", like the OAuth wearables, so the home page, the freshness view and
// "needs reconnecting" work the same way. The ticket is encrypted in
// access_token_enc; provider_user_id is the followed person's patientId; the
// non-secret rest (region, account id, name) is JSON in `scope`, a column
// LibreLinkUp otherwise has no use for.

interface Extra {
  region: string | null;
  accountId: string;
  name: string;
}

export interface LinkUpConnection {
  session: LinkUpSession;
  patient: LinkUpPatient;
  status: "active" | "needs_reconnect";
  lastSyncedAt: Date | null;
}

export async function saveLinkUpConnection(sql: SQL, session: LinkUpSession, patient: LinkUpPatient): Promise<void> {
  const extra: Extra = { region: session.region, accountId: session.accountId, name: patient.name };
  await sql`
    INSERT INTO ops.wearable_connections (provider, access_token_enc, token_expires_at, scope, provider_user_id, status, connected_at, last_error)
    VALUES (${LIBRE_PROVIDER}, ${encryptSecret(session.token)}, ${session.expiresAt}, ${JSON.stringify(extra)}, ${patient.patientId}, 'active', now(), NULL)
    ON CONFLICT (provider) DO UPDATE SET
      access_token_enc = EXCLUDED.access_token_enc, token_expires_at = EXCLUDED.token_expires_at,
      scope = EXCLUDED.scope, provider_user_id = EXCLUDED.provider_user_id,
      status = 'active', connected_at = now(), last_error = NULL
  `;
}

export async function loadLinkUpConnection(sql: SQL): Promise<LinkUpConnection | null> {
  const [row] = await sql`SELECT * FROM ops.wearable_connections WHERE provider = ${LIBRE_PROVIDER}`;
  if (!row) return null;
  const extra = JSON.parse(row.scope ?? "{}") as Extra;
  return {
    session: {
      token: decryptSecret(row.access_token_enc),
      expiresAt: row.token_expires_at ? new Date(row.token_expires_at) : null,
      accountId: extra.accountId,
      region: isLinkUpRegion(extra.region) ? extra.region : null
    },
    patient: { patientId: row.provider_user_id, name: extra.name ?? "Libre user" },
    status: row.status,
    lastSyncedAt: row.last_synced_at ? new Date(row.last_synced_at) : null
  };
}

export async function removeLinkUpConnection(sql: SQL): Promise<void> {
  await sql`DELETE FROM ops.wearable_connections WHERE provider = ${LIBRE_PROVIDER}`;
}

export interface LinkUpSyncResult {
  skipped?: string;
  readings?: number;
  // Hours since the previous sync, when longer than /graph's 12-hour reach.
  gapHours?: number;
}

const GRAPH_REACH_MS = 12 * 60 * 60 * 1000;

export async function syncLinkUp(config: PostgresConfig, userId: string, now = new Date()): Promise<LinkUpSyncResult> {
  const sql = new SQL(config.connectionString);
  try {
    const connection = await loadLinkUpConnection(sql);
    if (!connection) return { skipped: "not connected" };
    if (connection.status === "needs_reconnect") {
      throw new ReconnectRequiredError("LibreLinkUp's login expired or was revoked — click Reconnect on the home page.");
    }

    let session = connection.session;
    const keep = (renewed: LinkUpSession | null) => {
      if (renewed) session = renewed;
    };
    try {
      const base = `/llu/connections/${encodeURIComponent(connection.patient.patientId)}`;
      const graph = await linkUpGet<any>(session, `${base}/graph`);
      keep(graph.renewed);
      const logbook = await linkUpGet<unknown>(session, `${base}/logbook`);
      keep(logbook.renewed);

      const readings: WearableReading[] = readingsFromLinkUp(graph.data, logbook.data).map((r) => ({
        userId,
        metricType: "cgm_glucose",
        ts: r.ts,
        value: r.value,
        unit: "mg/dL",
        sourceProvider: LIBRE_PROVIDER,
        sourceDevice: "LibreLinkUp",
        context: r.context,
        sourceLocalTs: r.localTime
      }));
      const store = new TimeseriesStore(config);
      try {
        await store.upsertReadings(readings);
      } finally {
        await store.close();
      }

      await sql`
        UPDATE ops.wearable_connections SET
          access_token_enc = ${encryptSecret(session.token)}, token_expires_at = ${session.expiresAt},
          last_synced_at = ${now}, last_error = NULL
        WHERE provider = ${LIBRE_PROVIDER}
      `;
      const gap = connection.lastSyncedAt ? now.getTime() - connection.lastSyncedAt.getTime() : 0;
      return { readings: readings.length, ...(gap > GRAPH_REACH_MS ? { gapHours: Math.round(gap / 3_600_000) } : {}) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof ReconnectRequiredError) {
        await sql`UPDATE ops.wearable_connections SET status = 'needs_reconnect', last_error = ${message} WHERE provider = ${LIBRE_PROVIDER}`;
      } else {
        await sql`UPDATE ops.wearable_connections SET last_error = ${message} WHERE provider = ${LIBRE_PROVIDER}`;
      }
      throw error;
    }
  } finally {
    await sql.close();
  }
}

// Whose readings the LibreLinkUp login follows, for the home page.
export async function linkUpFollowingName(config: PostgresConfig): Promise<string | null> {
  const sql = new SQL(config.connectionString);
  try {
    const [row] = await sql`SELECT scope FROM ops.wearable_connections WHERE provider = ${LIBRE_PROVIDER}`;
    return row ? ((JSON.parse(row.scope ?? "{}") as Partial<Extra>).name ?? null) : null;
  } finally {
    await sql.close();
  }
}
