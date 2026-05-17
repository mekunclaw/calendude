// Calendar Provider Adapter Interface
// Each calendar provider (Google, Microsoft) implements this interface.

import type { Env } from '../types';
import type { CalendarAccount, SyncedEvent } from '../types';
import type { CalendarProvider } from '../types';

export type { CalendarProvider };

export interface TokenPair {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

export interface NewEvent {
  title: string;
  start: Date;
  end: Date;
  timezone: string;
}

export interface CalendarAdapter {
  readonly provider: CalendarProvider;
  getAuthUrl(env: Env): string;
  exchangeCode(env: Env, code: string): Promise<TokenPair>;
  refreshAccessToken(env: Env, refreshToken: string): Promise<TokenPair>;
  fetchEvents(
    env: Env,
    account: CalendarAccount,
    timeMin: Date,
    timeMax: Date,
  ): Promise<SyncedEvent[]>;
  createEvent(env: Env, account: CalendarAccount, event: NewEvent): Promise<string>;
  deleteEvent(env: Env, account: CalendarAccount, providerEventId: string): Promise<void>;
}
