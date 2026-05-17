-- Migration 001: Core Schema
-- Calendude D1 Database

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    line_user_id TEXT UNIQUE NOT NULL,
    display_name TEXT,
    approval_mode TEXT DEFAULT 'confirm',
    timezone TEXT DEFAULT 'Asia/Bangkok',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_accounts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    provider TEXT NOT NULL,
    email TEXT NOT NULL,
    access_token TEXT NOT NULL,
    refresh_token TEXT,
    token_expires_at INTEGER,
    calendar_id TEXT NOT NULL,
    is_active INTEGER DEFAULT 1,
    last_synced_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE(user_id, provider, email)
);

CREATE TABLE IF NOT EXISTS synced_events (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES calendar_accounts(id),
    provider_event_id TEXT NOT NULL,
    title TEXT,
    start_time INTEGER NOT NULL,
    end_time INTEGER NOT NULL,
    is_busy INTEGER DEFAULT 1,
    synced_at INTEGER NOT NULL,
    UNIQUE(account_id, provider_event_id)
);

CREATE INDEX IF NOT EXISTS idx_synced_events_time 
    ON synced_events(start_time, end_time);

CREATE INDEX IF NOT EXISTS idx_synced_events_account 
    ON synced_events(account_id);

CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    client_line_id TEXT NOT NULL,
    status TEXT DEFAULT 'active',
    proposed_slot_start INTEGER,
    proposed_slot_end INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    sender TEXT NOT NULL,
    content TEXT NOT NULL,
    intent TEXT,
    extracted_params TEXT,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_approvals (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    client_line_id TEXT NOT NULL,
    client_display_name TEXT,
    proposed_start INTEGER NOT NULL,
    proposed_end INTEGER NOT NULL,
    summary TEXT,
    status TEXT DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    resolved_at INTEGER
);

CREATE TABLE IF NOT EXISTS guardrail_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    client_line_id TEXT,
    layer INTEGER NOT NULL,
    trigger_type TEXT NOT NULL,
    original_message TEXT,
    action_taken TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
