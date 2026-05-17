// Adapter Tests
// Tests for Google, Microsoft adapters, and sync logic.
// Uses mocked fetch() — no real network calls.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { googleAdapter } from '../src/adapters/google';
import { microsoftAdapter } from '../src/adapters/microsoft';
import { syncAllCalendars, getBusyWindowsForUser } from '../src/adapters/sync';
import type { Env } from '../src/types';
import type { CalendarAccount, SyncedEvent } from '../src/types';

// ─── Helpers ───

function makeMockEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    OLLAMA_API_KEY: '',
    OLLAMA_ENDPOINT: '',
    LINE_CHANNEL_ACCESS_TOKEN: '',
    LINE_CHANNEL_SECRET: '',
    GOOGLE_CLIENT_ID: 'test-google-client-id',
    GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
    GOOGLE_REDIRECT_URI: 'https://example.com/oauth/google',
    MICROSOFT_CLIENT_ID: 'test-ms-client-id',
    MICROSOFT_CLIENT_SECRET: 'test-ms-client-secret',
    MICROSOFT_REDIRECT_URI: 'https://example.com/oauth/microsoft',
    ...overrides,
  };
}

function makeMockAccount(overrides: Partial<CalendarAccount> = {}): CalendarAccount {
  const now = Date.now();
  return {
    id: 'acct-001',
    user_id: 'user-001',
    provider: 'google',
    email: 'test@gmail.com',
    access_token: 'access-token-123',
    refresh_token: 'refresh-token-456',
    token_expires_at: now + 3600 * 1000,
    calendar_id: 'primary',
    is_active: 1,
    last_synced_at: null,
    created_at: now,
    ...overrides,
  };
}

// ─── Google Adapter Tests ───

describe('GoogleAdapter', () => {
  let env: Env;

  beforeEach(() => {
    env = makeMockEnv();
    vi.restoreAllMocks();
  });

  describe('getAuthUrl', () => {
    it('returns correct OAuth URL with params', () => {
      const url = googleAdapter.getAuthUrl(env);
      expect(url).toContain('https://accounts.google.com/o/oauth2/v2/auth');
      expect(url).toContain('client_id=test-google-client-id');
      expect(url).toContain('redirect_uri=https%3A%2F%2Fexample.com%2Foauth%2Fgoogle');
      expect(url).toContain('response_type=code');
      expect(url).toContain('access_type=offline');
      expect(url).toContain('prompt=consent');
      expect(url).toContain('scope=');
      expect(url).toContain('calendar.events');
      expect(url).toContain('calendar.readonly');
    });
  });

  describe('exchangeCode', () => {
    it('exchanges authorization code for token pair', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            access_token: 'new-access-token',
            refresh_token: 'new-refresh-token',
            expires_in: 3600,
          }),
          { status: 200 },
        ),
      );
      vi.stubGlobal('fetch', mockFetch);

      const result = await googleAdapter.exchangeCode(env, 'auth-code-123');

      expect(result.access_token).toBe('new-access-token');
      expect(result.refresh_token).toBe('new-refresh-token');
      expect(result.expires_in).toBe(3600);

      expect(mockFetch).toHaveBeenCalledWith(
        'https://oauth2.googleapis.com/token',
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }),
      );
    });

    it('throws on API error', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response('invalid_grant', { status: 400 }),
      );
      vi.stubGlobal('fetch', mockFetch);

      await expect(
        googleAdapter.exchangeCode(env, 'bad-code'),
      ).rejects.toThrow('Google token exchange failed');
    });
  });

  describe('refreshAccessToken', () => {
    it('refreshes access token using refresh token', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            access_token: 'refreshed-access-token',
            expires_in: 3600,
          }),
          { status: 200 },
        ),
      );
      vi.stubGlobal('fetch', mockFetch);

      const result = await googleAdapter.refreshAccessToken(env, 'refresh-abc');

      expect(result.access_token).toBe('refreshed-access-token');
      expect(result.expires_in).toBe(3600);

      const callBody = mockFetch.mock.calls[0][1].body as URLSearchParams;
      expect(callBody.get('grant_type')).toBe('refresh_token');
      expect(callBody.get('refresh_token')).toBe('refresh-abc');
    });

    it('throws on refresh failure', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response('invalid refresh', { status: 401 }),
      );
      vi.stubGlobal('fetch', mockFetch);

      await expect(
        googleAdapter.refreshAccessToken(env, 'bad-refresh'),
      ).rejects.toThrow('Google token refresh failed');
    });
  });

  describe('fetchEvents', () => {
    it('maps Google events to SyncedEvent format', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            items: [
              {
                id: 'evt-google-1',
                summary: 'Team Sync',
                start: { dateTime: '2026-06-01T09:00:00-07:00' },
                end: { dateTime: '2026-06-01T10:00:00-07:00' },
                status: 'confirmed',
                transparency: 'opaque',
              },
              {
                id: 'evt-google-2',
                summary: 'Lunch Break',
                start: { dateTime: '2026-06-01T12:00:00-07:00' },
                end: { dateTime: '2026-06-01T13:00:00-07:00' },
                status: 'confirmed',
                transparency: 'transparent',
              },
            ],
          }),
          { status: 200 },
        ),
      );
      vi.stubGlobal('fetch', mockFetch);

      const account = makeMockAccount();
      const timeMin = new Date('2026-06-01T00:00:00Z');
      const timeMax = new Date('2026-06-02T00:00:00Z');

      const events = await googleAdapter.fetchEvents(env, account, timeMin, timeMax);

      expect(events).toHaveLength(2);

      // Event 1: busy
      expect(events[0].title).toBe('Team Sync');
      expect(events[0].account_id).toBe('acct-001');
      expect(events[0].provider_event_id).toBe('evt-google-1');
      expect(events[0].is_busy).toBe(1);
      expect(events[0].start_time).toBeGreaterThan(0);
      expect(events[0].end_time).toBeGreaterThan(events[0].start_time);

      // Event 2: free (transparent)
      expect(events[1].title).toBe('Lunch Break');
      expect(events[1].is_busy).toBe(0);
    });

    it('skips cancelled events', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            items: [
              {
                id: 'evt-1',
                summary: 'Active',
                start: { dateTime: '2026-06-01T09:00:00Z' },
                end: { dateTime: '2026-06-01T10:00:00Z' },
                status: 'confirmed',
              },
              {
                id: 'evt-2',
                summary: 'Cancelled',
                start: { dateTime: '2026-06-01T10:00:00Z' },
                end: { dateTime: '2026-06-01T11:00:00Z' },
                status: 'cancelled',
              },
            ],
          }),
          { status: 200 },
        ),
      );
      vi.stubGlobal('fetch', mockFetch);

      const account = makeMockAccount();
      const events = await googleAdapter.fetchEvents(
        env,
        account,
        new Date('2026-06-01'),
        new Date('2026-06-02'),
      );

      expect(events).toHaveLength(1);
      expect(events[0].title).toBe('Active');
    });

    it('handles pagination', async () => {
      let callCount = 0;
      const mockFetch = vi.fn().mockImplementation(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                items: [
                  {
                    id: 'evt-page1',
                    summary: 'Page 1 Event',
                    start: { dateTime: '2026-06-01T09:00:00Z' },
                    end: { dateTime: '2026-06-01T10:00:00Z' },
                    status: 'confirmed',
                  },
                ],
                nextPageToken: 'page2token',
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  id: 'evt-page2',
                  summary: 'Page 2 Event',
                  start: { dateTime: '2026-06-01T11:00:00Z' },
                  end: { dateTime: '2026-06-01T12:00:00Z' },
                  status: 'confirmed',
                },
              ],
            }),
            { status: 200 },
          ),
        );
      });
      vi.stubGlobal('fetch', mockFetch);

      const account = makeMockAccount();
      const events = await googleAdapter.fetchEvents(
        env,
        account,
        new Date('2026-06-01'),
        new Date('2026-06-02'),
      );

      expect(events).toHaveLength(2);
      expect(events[0].title).toBe('Page 1 Event');
      expect(events[1].title).toBe('Page 2 Event');
      expect(callCount).toBe(2);
    });

    it('handles all-day events (date only, no dateTime)', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            items: [
              {
                id: 'all-day-1',
                summary: 'Holiday',
                start: { date: '2026-06-01' },
                end: { date: '2026-06-02' },
                status: 'confirmed',
              },
            ],
          }),
          { status: 200 },
        ),
      );
      vi.stubGlobal('fetch', mockFetch);

      const account = makeMockAccount();
      const events = await googleAdapter.fetchEvents(
        env,
        account,
        new Date('2026-06-01'),
        new Date('2026-06-02'),
      );

      expect(events).toHaveLength(1);
      expect(events[0].title).toBe('Holiday');
      expect(events[0].start_time).toBe(
        new Date('2026-06-01T00:00:00').getTime(),
      );
      expect(events[0].end_time).toBe(
        new Date('2026-06-02T00:00:00').getTime(),
      );
    });
  });

  describe('createEvent', () => {
    it('creates an event and returns event ID', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ id: 'new-event-123', status: 'confirmed' }),
          { status: 200 },
        ),
      );
      vi.stubGlobal('fetch', mockFetch);

      const account = makeMockAccount();
      const result = await googleAdapter.createEvent(env, account, {
        title: 'Test Meeting',
        start: new Date('2026-06-01T14:00:00Z'),
        end: new Date('2026-06-01T15:00:00Z'),
        timezone: 'America/Los_Angeles',
      });

      expect(result).toBe('new-event-123');
    });
  });

  describe('deleteEvent', () => {
    it('deletes an event by provider event ID', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(null, { status: 204 }),
      );
      vi.stubGlobal('fetch', mockFetch);

      const account = makeMockAccount();
      await expect(
        googleAdapter.deleteEvent(env, account, 'evt-to-delete'),
      ).resolves.toBeUndefined();
    });
  });
});

// ─── Microsoft Adapter Tests ───

describe('MicrosoftAdapter', () => {
  let env: Env;

  beforeEach(() => {
    env = makeMockEnv();
    vi.restoreAllMocks();
  });

  describe('getAuthUrl', () => {
    it('returns correct Microsoft OAuth URL', () => {
      const url = microsoftAdapter.getAuthUrl(env);
      expect(url).toContain('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
      expect(url).toContain('client_id=test-ms-client-id');
      expect(url).toContain('response_type=code');
      expect(url).toContain('Calendars.ReadWrite');
      expect(url).toContain('offline_access');
    });
  });

  describe('exchangeCode', () => {
    it('exchanges code for token pair', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            access_token: 'ms-access-token',
            refresh_token: 'ms-refresh-token',
            expires_in: 3600,
          }),
          { status: 200 },
        ),
      );
      vi.stubGlobal('fetch', mockFetch);

      const result = await microsoftAdapter.exchangeCode(env, 'ms-auth-code');

      expect(result.access_token).toBe('ms-access-token');
      expect(result.refresh_token).toBe('ms-refresh-token');
    });

    it('throws on error response', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response('bad request', { status: 400 }),
      );
      vi.stubGlobal('fetch', mockFetch);

      await expect(
        microsoftAdapter.exchangeCode(env, 'bad-code'),
      ).rejects.toThrow('Microsoft token exchange failed');
    });
  });

  describe('refreshAccessToken', () => {
    it('refreshes token and returns new pair', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            access_token: 'new-ms-access',
            refresh_token: 'new-ms-refresh',
            expires_in: 3600,
          }),
          { status: 200 },
        ),
      );
      vi.stubGlobal('fetch', mockFetch);

      const result = await microsoftAdapter.refreshAccessToken(env, 'old-refresh');

      expect(result.access_token).toBe('new-ms-access');
      expect(result.refresh_token).toBe('new-ms-refresh');

      const callBody = mockFetch.mock.calls[0][1].body as URLSearchParams;
      expect(callBody.get('grant_type')).toBe('refresh_token');
    });
  });

  describe('fetchEvents', () => {
    it('maps Microsoft events to SyncedEvent format', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            value: [
              {
                id: 'ms-ev-1',
                subject: 'Standup',
                start: { dateTime: '2026-06-01T09:00:00.0000000', timeZone: 'UTC' },
                end: { dateTime: '2026-06-01T09:30:00.0000000', timeZone: 'UTC' },
                showAs: 'busy',
              },
              {
                id: 'ms-ev-2',
                subject: 'Available Slot',
                start: { dateTime: '2026-06-01T14:00:00.0000000', timeZone: 'UTC' },
                end: { dateTime: '2026-06-01T15:00:00.0000000', timeZone: 'UTC' },
                showAs: 'free',
              },
            ],
          }),
          { status: 200 },
        ),
      );
      vi.stubGlobal('fetch', mockFetch);

      const account = makeMockAccount({ provider: 'microsoft' });
      const events = await microsoftAdapter.fetchEvents(
        env,
        account,
        new Date('2026-06-01'),
        new Date('2026-06-02'),
      );

      expect(events).toHaveLength(2);

      // Busy event
      expect(events[0].title).toBe('Standup');
      expect(events[0].provider_event_id).toBe('ms-ev-1');
      expect(events[0].is_busy).toBe(1);

      // Free event
      expect(events[1].title).toBe('Available Slot');
      expect(events[1].is_busy).toBe(0);
    });

    it('skips cancelled Microsoft events', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            value: [
              {
                id: 'active-1',
                subject: 'Active Event',
                start: { dateTime: '2026-06-01T09:00:00.0000000', timeZone: 'UTC' },
                end: { dateTime: '2026-06-01T10:00:00.0000000', timeZone: 'UTC' },
                isCancelled: false,
              },
              {
                id: 'cancelled-1',
                subject: 'Cancelled Event',
                start: { dateTime: '2026-06-01T10:00:00.0000000', timeZone: 'UTC' },
                end: { dateTime: '2026-06-01T11:00:00.0000000', timeZone: 'UTC' },
                isCancelled: true,
              },
            ],
          }),
          { status: 200 },
        ),
      );
      vi.stubGlobal('fetch', mockFetch);

      const account = makeMockAccount({ provider: 'microsoft' });
      const events = await microsoftAdapter.fetchEvents(
        env,
        account,
        new Date('2026-06-01'),
        new Date('2026-06-02'),
      );

      expect(events).toHaveLength(1);
      expect(events[0].title).toBe('Active Event');
    });

    it('handles OData pagination with @odata.nextLink', async () => {
      let callCount = 0;
      const mockFetch = vi.fn().mockImplementation(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                value: [
                  {
                    id: 'ms-page1',
                    subject: 'Page 1',
                    start: { dateTime: '2026-06-01T09:00:00.0000000', timeZone: 'UTC' },
                    end: { dateTime: '2026-06-01T10:00:00.0000000', timeZone: 'UTC' },
                  },
                ],
                '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendar/calendarView?$skip=10',
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              value: [
                {
                  id: 'ms-page2',
                  subject: 'Page 2',
                  start: { dateTime: '2026-06-01T11:00:00.0000000', timeZone: 'UTC' },
                  end: { dateTime: '2026-06-01T12:00:00.0000000', timeZone: 'UTC' },
                },
              ],
            }),
            { status: 200 },
          ),
        );
      });
      vi.stubGlobal('fetch', mockFetch);

      const account = makeMockAccount({ provider: 'microsoft' });
      const events = await microsoftAdapter.fetchEvents(
        env,
        account,
        new Date('2026-06-01'),
        new Date('2026-06-02'),
      );

      expect(events).toHaveLength(2);
      expect(callCount).toBe(2);
    });
  });

  describe('createEvent', () => {
    it('creates event on Microsoft Graph and returns ID', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ id: 'ms-new-event-id' }),
          { status: 201 },
        ),
      );
      vi.stubGlobal('fetch', mockFetch);

      const account = makeMockAccount({ provider: 'microsoft' });
      const result = await microsoftAdapter.createEvent(env, account, {
        title: 'MS Meeting',
        start: new Date('2026-06-01T14:00:00Z'),
        end: new Date('2026-06-01T15:00:00Z'),
        timezone: 'UTC',
      });

      expect(result).toBe('ms-new-event-id');
    });
  });

  describe('deleteEvent', () => {
    it('deletes event from Microsoft Graph', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(null, { status: 204 }),
      );
      vi.stubGlobal('fetch', mockFetch);

      const account = makeMockAccount({ provider: 'microsoft' });
      await expect(
        microsoftAdapter.deleteEvent(env, account, 'ms-ev-delete'),
      ).resolves.toBeUndefined();
    });
  });
});

// ─── Sync Tests ───

describe('syncAllCalendars', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('returns zero when no active accounts', async () => {
    const mockDb = {
      prepare: vi.fn().mockReturnThis(),
      bind: vi.fn().mockReturnThis(),
      run: vi.fn().mockResolvedValue({ results: [] }),
      batch: vi.fn().mockResolvedValue([]),
    } as unknown as D1Database;

    const env = makeMockEnv({ DB: mockDb });
    const result = await syncAllCalendars(env);

    expect(result).toEqual({ synced: 0, errors: 0 });
  });

  it('syncs events for active accounts', async () => {
    const now = Date.now();

    const accounts: CalendarAccount[] = [
      {
        id: 'acct-1',
        user_id: 'user-1',
        provider: 'google',
        email: 'test@gmail.com',
        access_token: 'tok-1',
        refresh_token: 'ref-1',
        token_expires_at: now + 3600_000,
        calendar_id: 'primary',
        is_active: 1,
        last_synced_at: null,
        created_at: now,
      },
    ];

    let callCount = 0;
    const mockDb = {
      prepare: vi.fn().mockReturnThis(),
      bind: vi.fn().mockReturnThis(),
      run: vi.fn((query?: string) => {
        callCount++;
        if (callCount === 1) {
          // SELECT from calendar_accounts
          return Promise.resolve({ results: accounts });
        }
        // UPDATE last_synced_at
        return Promise.resolve({});
      }),
      batch: vi.fn().mockResolvedValue([]),
    } as unknown as D1Database;

    // Mock Google API response for fetchEvents
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          items: [
            {
              id: 'evt-sync-1',
              summary: 'Synced Event',
              start: { dateTime: '2026-06-01T09:00:00Z' },
              end: { dateTime: '2026-06-01T10:00:00Z' },
              status: 'confirmed',
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', mockFetch);

    const env = makeMockEnv({ DB: mockDb });
    const result = await syncAllCalendars(env);

    expect(result.synced).toBe(1);
    expect(result.errors).toBe(0);
    // batch should have been called to upsert the event
    expect(mockDb.batch).toHaveBeenCalled();
  });

  it('records errors without crashing on per-account failure', async () => {
    const now = Date.now();

    const accounts: CalendarAccount[] = [
      {
        id: 'bad-acct',
        user_id: 'user-1',
        provider: 'google',
        email: 'bad@gmail.com',
        access_token: 'bad-tok',
        refresh_token: null,
        token_expires_at: now + 3600_000,
        calendar_id: 'primary',
        is_active: 1,
        last_synced_at: null,
        created_at: now,
      },
      {
        id: 'good-acct',
        user_id: 'user-2',
        provider: 'google',
        email: 'good@gmail.com',
        access_token: 'good-tok',
        refresh_token: null,
        token_expires_at: now + 3600_000,
        calendar_id: 'primary',
        is_active: 1,
        last_synced_at: null,
        created_at: now,
      },
    ];

    let callCount = 0;
    const mockDb = {
      prepare: vi.fn().mockReturnThis(),
      bind: vi.fn().mockReturnThis(),
      run: vi.fn(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve({ results: accounts });
        }
        return Promise.resolve({});
      }),
      batch: vi.fn().mockResolvedValue([]),
    } as unknown as D1Database;

    // First fetch fails, second succeeds
    let fetchCallCount = 0;
    const mockFetch = vi.fn().mockImplementation(() => {
      fetchCallCount++;
      if (fetchCallCount === 1) {
        return Promise.resolve(new Response('auth error', { status: 401 }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                id: 'evt-ok',
                summary: 'OK Event',
                start: { dateTime: '2026-06-01T09:00:00Z' },
                end: { dateTime: '2026-06-01T10:00:00Z' },
                status: 'confirmed',
              },
            ],
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    const env = makeMockEnv({ DB: mockDb });
    const result = await syncAllCalendars(env);

    expect(result.synced).toBe(1);
    expect(result.errors).toBe(1);
  });

  it('refreshes token when near expiry', async () => {
    const now = Date.now();

    const accounts: CalendarAccount[] = [
      {
        id: 'acct-expiring',
        user_id: 'user-1',
        provider: 'google',
        email: 'test@gmail.com',
        access_token: 'old-token',
        refresh_token: 'refresh-abc',
        token_expires_at: now + 5 * 60 * 1000, // 5 minutes left — below 10 min threshold
        calendar_id: 'primary',
        is_active: 1,
        last_synced_at: null,
        created_at: now,
      },
    ];

    let callCount = 0;
    const mockDb = {
      prepare: vi.fn().mockReturnThis(),
      bind: vi.fn().mockReturnThis(),
      run: vi.fn(() => {
        callCount++;
        if (callCount === 1) return Promise.resolve({ results: accounts });
        // UPDATE for token refresh
        if (callCount === 2) return Promise.resolve({});
        // UPDATE for last_synced_at
        return Promise.resolve({});
      }),
      batch: vi.fn().mockResolvedValue([]),
    } as unknown as D1Database;

    // First call: refresh token; second call: fetch events
    let fetchCallCount = 0;
    const mockFetch = vi.fn().mockImplementation(() => {
      fetchCallCount++;
      if (fetchCallCount === 1) {
        // Token refresh response
        return Promise.resolve(
          new Response(
            JSON.stringify({
              access_token: 'fresh-token',
              expires_in: 3600,
            }),
            { status: 200 },
          ),
        );
      }
      // Events response (uses fresh token)
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                id: 'evt-1',
                summary: 'After Refresh',
                start: { dateTime: '2026-06-01T09:00:00Z' },
                end: { dateTime: '2026-06-01T10:00:00Z' },
                status: 'confirmed',
              },
            ],
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    const env = makeMockEnv({ DB: mockDb });
    const result = await syncAllCalendars(env);

    expect(result.synced).toBe(1);
    expect(result.errors).toBe(0);
    // The token refresh should have been called first
    const refreshCallBody = mockFetch.mock.calls[0][1].body as URLSearchParams;
    expect(refreshCallBody.get('grant_type')).toBe('refresh_token');
  });
});

// ─── getBusyWindowsForUser Tests ───

describe('getBusyWindowsForUser', () => {
  it('returns busy windows from synced_events', async () => {
    const mockDb = {
      prepare: vi.fn().mockReturnThis(),
      bind: vi.fn().mockReturnThis(),
      run: vi.fn().mockResolvedValue({
        results: [
          { start_time: 1717200000000, end_time: 1717203600000 },
          { start_time: 1717210800000, end_time: 1717214400000 },
        ],
      }),
      batch: vi.fn(),
    } as unknown as D1Database;

    const env = makeMockEnv({ DB: mockDb });
    const result = await getBusyWindowsForUser(
      env,
      'user-1',
      new Date('2026-06-01T00:00:00Z'),
      new Date('2026-06-02T00:00:00Z'),
    );

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({ start: 1717200000000, end: 1717203600000 });
    expect(result[1]).toEqual({ start: 1717210800000, end: 1717214400000 });

    // Verify query parameters
    expect(mockDb.bind).toHaveBeenCalledWith(
      'user-1',
      expect.any(Number),
      expect.any(Number),
    );
  });

  it('returns empty array when no busy windows found', async () => {
    const mockDb = {
      prepare: vi.fn().mockReturnThis(),
      bind: vi.fn().mockReturnThis(),
      run: vi.fn().mockResolvedValue({ results: [] }),
      batch: vi.fn(),
    } as unknown as D1Database;

    const env = makeMockEnv({ DB: mockDb });
    const result = await getBusyWindowsForUser(
      env,
      'user-1',
      new Date('2026-06-01'),
      new Date('2026-06-02'),
    );

    expect(result).toEqual([]);
  });
});
