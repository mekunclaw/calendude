// Calendar Sync — Cron-powered sync from providers into D1
// Runs via Cloudflare cron trigger to keep synced_events table current.

import type { Env } from '../types';
import type { CalendarAccount, BusyWindow } from '../types';
import type { CalendarAdapter } from './provider';
import { googleAdapter } from './google';
import { microsoftAdapter } from './microsoft';

const ADAPTERS: Record<string, CalendarAdapter> = {
  google: googleAdapter,
  microsoft: microsoftAdapter,
};

const SYNC_WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const REFRESH_THRESHOLD_MS = 10 * 60 * 1000; // 10 minutes

// ─── Helpers ───

async function ensureFreshToken(
  env: Env,
  account: CalendarAccount,
  adapter: CalendarAdapter,
): Promise<string> {
  const now = Date.now();
  const expiresAt = account.token_expires_at;

  // No expiry info or still valid — use current token
  if (!expiresAt || expiresAt - now > REFRESH_THRESHOLD_MS) {
    return account.access_token;
  }

  // Need to refresh
  if (!account.refresh_token) {
    throw new Error(
      `Token expired for account ${account.id} and no refresh_token available`,
    );
  }

  const pair = await adapter.refreshAccessToken(env, account.refresh_token);

  // Update D1 with new token
  const newExpiresAt = pair.expires_in ? now + pair.expires_in * 1000 : null;
  await env.DB.prepare(
    `UPDATE calendar_accounts
     SET access_token = ?,
         refresh_token = COALESCE(?, refresh_token),
         token_expires_at = ?
     WHERE id = ?`,
  )
    .bind(
      pair.access_token,
      pair.refresh_token ?? null,
      newExpiresAt,
      account.id,
    )
    .run();

  // Mutate in-memory account for the rest of this sync cycle
  account.access_token = pair.access_token;
  if (pair.refresh_token) account.refresh_token = pair.refresh_token;
  account.token_expires_at = newExpiresAt;

  return pair.access_token;
}

async function upsertEvents(
  db: D1Database,
  events: Array<{
    id: string;
    account_id: string;
    provider_event_id: string;
    title: string | null;
    start_time: number;
    end_time: number;
    is_busy: number;
    synced_at: number;
  }>,
): Promise<void> {
  if (events.length === 0) return;

  // D1 batch insert — use INSERT OR REPLACE for upsert behavior
  // Due to UNIQUE(account_id, provider_event_id), this replaces on conflict
  const stmts = events.map((e) =>
    db
      .prepare(
        `INSERT OR REPLACE INTO synced_events
         (id, account_id, provider_event_id, title, start_time, end_time, is_busy, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        e.id,
        e.account_id,
        e.provider_event_id,
        e.title,
        e.start_time,
        e.end_time,
        e.is_busy,
        e.synced_at,
      ),
  );

  const batch = stmts.map((s) => s as unknown as { sql: string; params: unknown[] });
  await db.batch(batch);
}

// ─── Public API ───

/**
 * Sync all active calendar accounts. Called by cron trigger.
 * Returns count of successfully synced accounts and errors.
 */
export async function syncAllCalendars(env: Env): Promise<{
  synced: number;
  errors: number;
}> {
  const now = Date.now();
  const timeMin = new Date(now);
  const timeMax = new Date(now + SYNC_WINDOW_MS);

  const { results } = await env.DB.prepare(
    `SELECT * FROM calendar_accounts WHERE is_active = 1`,
  ).run<CalendarAccount>();

  if (!results || results.length === 0) {
    return { synced: 0, errors: 0 };
  }

  let synced = 0;
  let errors = 0;

  for (const account of results) {
    try {
      const adapter = ADAPTERS[account.provider];
      if (!adapter) {
        console.error(`Unknown provider: ${account.provider} for account ${account.id}`);
        errors++;
        continue;
      }

      // Refresh token if needed
      await ensureFreshToken(env, account, adapter);

      // Fetch events from provider
      const events = await adapter.fetchEvents(env, account, timeMin, timeMax);

      // Upsert into D1
      await upsertEvents(env.DB, events);

      // Update last_synced_at
      await env.DB.prepare(
        `UPDATE calendar_accounts SET last_synced_at = ? WHERE id = ?`,
      )
        .bind(now, account.id)
        .run();

      synced++;
    } catch (err) {
      console.error(`Sync failed for account ${account.id}:`, err);
      errors++;
    }
  }

  return { synced, errors };
}

/**
 * Get all busy windows for a user across all their active calendar accounts,
 * filtered by time range.
 */
export async function getBusyWindowsForUser(
  env: Env,
  userId: string,
  timeMin: Date,
  timeMax: Date,
): Promise<BusyWindow[]> {
  const timeMinMs = timeMin.getTime();
  const timeMaxMs = timeMax.getTime();

  const { results } = await env.DB.prepare(
    `SELECT se.start_time, se.end_time
     FROM synced_events se
     JOIN calendar_accounts ca ON ca.id = se.account_id
     WHERE ca.user_id = ?
       AND ca.is_active = 1
       AND se.is_busy = 1
       AND se.end_time > ?
       AND se.start_time < ?
     ORDER BY se.start_time ASC`,
  )
    .bind(userId, timeMinMs, timeMaxMs)
    .run<{ start_time: number; end_time: number }>();

  return (results ?? []).map((r) => ({
    start: r.start_time,
    end: r.end_time,
  }));
}
