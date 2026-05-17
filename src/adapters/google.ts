// Google Calendar Adapter
// Implements CalendarAdapter for Google Calendar v3 API.

import type { Env } from '../types';
import type { CalendarAccount, SyncedEvent, CalendarProvider } from '../types';
import type { CalendarAdapter, TokenPair, NewEvent } from './provider';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3';

const SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
];

function mapGoogleEvent(
  accountId: string,
  googleEvent: Record<string, unknown>,
  syncedAt: number,
): SyncedEvent {
  const startRaw = googleEvent.start as Record<string, string> | undefined;
  const endRaw = googleEvent.end as Record<string, string> | undefined;

  const startMs = startRaw?.dateTime
    ? new Date(startRaw.dateTime).getTime()
    : startRaw?.date
      ? new Date(startRaw.date + 'T00:00:00').getTime()
      : 0;

  const endMs = endRaw?.dateTime
    ? new Date(endRaw.dateTime).getTime()
    : endRaw?.date
      ? new Date(endRaw.date + 'T00:00:00').getTime()
      : 0;

  const transparency = googleEvent.transparency as string | undefined;
  const isBusy = transparency === 'transparent' ? 0 : 1;

  return {
    id: crypto.randomUUID(),
    account_id: accountId,
    provider_event_id: googleEvent.id as string,
    title: (googleEvent.summary as string) ?? null,
    start_time: startMs,
    end_time: endMs,
    is_busy: isBusy,
    synced_at: syncedAt,
  };
}

async function googleApiFetch(
  url: string,
  accessToken: string,
  init?: RequestInit,
): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...init?.headers,
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Google API error ${res.status}: ${body}`);
  }
  return res;
}

export const googleAdapter: CalendarAdapter = {
  provider: 'google' as CalendarProvider,

  getAuthUrl(env: Env): string {
    const params = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: env.GOOGLE_REDIRECT_URI,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      scope: SCOPES.join(' '),
    });
    return `${GOOGLE_AUTH_URL}?${params.toString()}`;
  },

  async exchangeCode(env: Env, code: string): Promise<TokenPair> {
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: env.GOOGLE_REDIRECT_URI,
        grant_type: 'authorization_code',
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Google token exchange failed: ${body}`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    return {
      access_token: data.access_token as string,
      refresh_token: data.refresh_token as string | undefined,
      expires_in: data.expires_in as number | undefined,
    };
  },

  async refreshAccessToken(env: Env, refreshToken: string): Promise<TokenPair> {
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Google token refresh failed: ${body}`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    return {
      access_token: data.access_token as string,
      expires_in: data.expires_in as number | undefined,
    };
  },

  async fetchEvents(
    env: Env,
    account: CalendarAccount,
    timeMin: Date,
    timeMax: Date,
  ): Promise<SyncedEvent[]> {
    const events: SyncedEvent[] = [];
    const syncedAt = Date.now();
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({
        timeMin: timeMin.toISOString(),
        timeMax: timeMax.toISOString(),
        singleEvents: 'true',
        orderBy: 'startTime',
      });
      if (pageToken) params.set('pageToken', pageToken);

      const url = `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(account.calendar_id)}/events?${params.toString()}`;
      const res = await googleApiFetch(url, account.access_token);
      const data = (await res.json()) as Record<string, unknown>;

      const items = data.items as Array<Record<string, unknown>> | undefined;
      if (items) {
        for (const item of items) {
          // Skip cancelled events
          if (item.status === 'cancelled') continue;
          events.push(mapGoogleEvent(account.id, item, syncedAt));
        }
      }

      pageToken = data.nextPageToken as string | undefined;
    } while (pageToken);

    return events;
  },

  async createEvent(
    env: Env,
    account: CalendarAccount,
    event: NewEvent,
  ): Promise<string> {
    const body = {
      summary: event.title,
      start: {
        dateTime: event.start.toISOString(),
        timeZone: event.timezone,
      },
      end: {
        dateTime: event.end.toISOString(),
        timeZone: event.timezone,
      },
    };

    const url = `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(account.calendar_id)}/events`;
    const res = await googleApiFetch(url, account.access_token, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as Record<string, unknown>;
    return data.id as string;
  },

  async deleteEvent(
    env: Env,
    account: CalendarAccount,
    providerEventId: string,
  ): Promise<void> {
    const url = `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(account.calendar_id)}/events/${encodeURIComponent(providerEventId)}`;
    await googleApiFetch(url, account.access_token, { method: 'DELETE' });
  },
};
