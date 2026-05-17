// Microsoft Graph Calendar Adapter
// Implements CalendarAdapter for Microsoft Graph API.

import type { Env } from '../types';
import type { CalendarAccount, SyncedEvent, CalendarProvider } from '../types';
import type { CalendarAdapter, TokenPair, NewEvent } from './provider';

const MICROSOFT_AUTH_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const MICROSOFT_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const MICROSOFT_GRAPH_API = 'https://graph.microsoft.com/v1.0';

const SCOPES = ['Calendars.ReadWrite', 'offline_access'];

function mapMicrosoftEvent(
  accountId: string,
  msEvent: Record<string, unknown>,
  syncedAt: number,
): SyncedEvent {
  const startRaw = msEvent.start as Record<string, string> | undefined;
  const endRaw = msEvent.end as Record<string, string> | undefined;

  const startMs = startRaw?.dateTime
    ? new Date(startRaw.dateTime + (startRaw.timeZone ? '' : 'Z')).getTime()
    : 0;

  const endMs = endRaw?.dateTime
    ? new Date(endRaw.dateTime + (endRaw.timeZone ? '' : 'Z')).getTime()
    : 0;

  const showAs = msEvent.showAs as string | undefined;
  // free, tentative, busy, oof, workingElsewhere, unknown
  const isBusy = showAs === 'free' ? 0 : 1;

  return {
    id: crypto.randomUUID(),
    account_id: accountId,
    provider_event_id: msEvent.id as string,
    title: (msEvent.subject as string) ?? null,
    start_time: startMs,
    end_time: endMs,
    is_busy: isBusy,
    synced_at: syncedAt,
  };
}

async function msGraphFetch(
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
    throw new Error(`Microsoft Graph error ${res.status}: ${body}`);
  }
  return res;
}

export const microsoftAdapter: CalendarAdapter = {
  provider: 'microsoft' as CalendarProvider,

  getAuthUrl(env: Env): string {
    const params = new URLSearchParams({
      client_id: env.MICROSOFT_CLIENT_ID,
      redirect_uri: env.MICROSOFT_REDIRECT_URI,
      response_type: 'code',
      scope: SCOPES.join(' '),
    });
    return `${MICROSOFT_AUTH_URL}?${params.toString()}`;
  },

  async exchangeCode(env: Env, code: string): Promise<TokenPair> {
    const res = await fetch(MICROSOFT_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: env.MICROSOFT_CLIENT_ID,
        client_secret: env.MICROSOFT_CLIENT_SECRET,
        redirect_uri: env.MICROSOFT_REDIRECT_URI,
        grant_type: 'authorization_code',
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Microsoft token exchange failed: ${body}`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    return {
      access_token: data.access_token as string,
      refresh_token: data.refresh_token as string | undefined,
      expires_in: data.expires_in as number | undefined,
    };
  },

  async refreshAccessToken(env: Env, refreshToken: string): Promise<TokenPair> {
    const res = await fetch(MICROSOFT_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.MICROSOFT_CLIENT_ID,
        client_secret: env.MICROSOFT_CLIENT_SECRET,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Microsoft token refresh failed: ${body}`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    return {
      access_token: data.access_token as string,
      refresh_token: data.refresh_token as string | undefined,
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
    let nextLink: string | undefined;

    const baseParams = new URLSearchParams({
      startDateTime: timeMin.toISOString(),
      endDateTime: timeMax.toISOString(),
    });

    let url = `${MICROSOFT_GRAPH_API}/me/calendar/calendarView?${baseParams.toString()}`;

    do {
      const fetchUrl = nextLink ?? url;
      const res = await msGraphFetch(fetchUrl, account.access_token, {
        headers: {
          Prefer: 'outlook.timezone="UTC"',
        },
      });
      const data = (await res.json()) as Record<string, unknown>;

      const items = (data.value as Array<Record<string, unknown>>) ?? [];
      for (const item of items) {
        // Skip cancelled events
        if (item.isCancelled === true) continue;
        events.push(mapMicrosoftEvent(account.id, item, syncedAt));
      }

      nextLink = data['@odata.nextLink'] as string | undefined;
    } while (nextLink);

    return events;
  },

  async createEvent(
    env: Env,
    account: CalendarAccount,
    event: NewEvent,
  ): Promise<string> {
    const body = {
      subject: event.title,
      start: {
        dateTime: event.start.toISOString(),
        timeZone: event.timezone,
      },
      end: {
        dateTime: event.end.toISOString(),
        timeZone: event.timezone,
      },
    };

    const url = `${MICROSOFT_GRAPH_API}/me/events`;
    const res = await msGraphFetch(url, account.access_token, {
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
    const url = `${MICROSOFT_GRAPH_API}/me/events/${encodeURIComponent(providerEventId)}`;
    await msGraphFetch(url, account.access_token, { method: 'DELETE' });
  },
};
