# Calendude — Setup & Deployment Guide

## Overview

Calendude is an agentic calendar scheduling bot for Line. Connect your Google and Microsoft calendars, and clients can book meetings with you via natural language in Line chat — no more back-and-forth scheduling ping-pong.

### Architecture

```
┌────────────────────────────────────────────────────────────────┐
│                         CALENDUDE                               │
│                                                                 │
│  ┌──────────┐     ┌──────────────────┐     ┌──────────────┐    │
│  │  Client   │────▶│  Worker API       │────▶│  Ollama Cloud │   │
│  │  (Line)   │◀────│  (TypeScript)     │◀────│  (deepseek-   │   │
│  └──────────┘     │                   │     │   v4-pro)     │    │
│                   │  - Line webhook   │     └──────────────┘    │
│                   │  - Intent extract │                         │
│                   │  - Slot compute   │     ┌──────────────┐    │
│                   │  - Event create   │     │  Google APIs  │    │
│                   │  - Approval mgmt  │────▶│  (Calendar v3)│    │
│                   └────────┬─────────┘     └──────────────┘    │
│                            │                                    │
│                   ┌────────▼─────────┐     ┌──────────────┐    │
│                   │       D1          │     │  Microsoft    │    │
│                   │                   │     │  Graph API    │    │
│                   │  - users          │────▶│               │    │
│                   │  - calendar_accts │     └──────────────┘    │
│                   │  - synced_events  │                         │
│                   │  - conversations  │                         │
│                   │  - pending_approv │                         │
│                   └────────▲─────────┘                         │
│                            │                                    │
│                   ┌────────┴─────────┐                         │
│                   │  Cron Trigger     │                         │
│                   │  (every minute)   │                         │
│                   │                   │                         │
│                   │  Syncs calendar   │                         │
│                   │  events → D1      │                         │
│                   │  Token refresh    │                         │
│                   └──────────────────┘                         │
│                                                                 │
│  ┌──────────┐     ┌──────────────────┐                         │
│  │  Owner    │────▶│  Pages Dashboard │                         │
│  │  (Browser)│◀────│  (Static HTML)   │                         │
│  └──────────┘     │                   │                         │
│                   │  - Google OAuth   │                         │
│                   │  - MS OAuth       │                         │
│                   │  - Connection     │                         │
│                   │    status         │                         │
│                   │  - Booking log    │                         │
│                   └──────────────────┘                         │
└────────────────────────────────────────────────────────────────┘
```

### Tech Stack

- **Runtime:** Cloudflare Workers (edge compute)
- **Database:** Cloudflare D1 (SQLite at the edge)
- **Dashboard:** Cloudflare Pages (static site served from Worker assets)
- **LLM:** Ollama Cloud (`deepseek-v4-pro`)
- **Messaging:** Line Messaging API
- **Calendars:** Google Calendar v3 API + Microsoft Graph API
- **Language:** TypeScript
- **Testing:** Vitest + Cloudflare Workers pool
- **CI/CD:** GitHub Actions → Wrangler → Cloudflare
- **Guardrails:** 7-layer LLM safety harness (classification → sanitization → LLM extraction → validation → deterministic action → response generation → output sanitization)

---

## Prerequisites

Before you begin, you'll need accounts and credentials from these services:

1. **Cloudflare account** — for Workers, D1, and Pages
2. **Google Cloud Console project** — for Google Calendar OAuth
3. **Azure AD app registration** — for Microsoft 365 / Outlook Calendar OAuth
4. **Line Developers account** — for Line Messaging API bot
5. **Ollama Cloud account** — for LLM (`deepseek-v4-pro`)
6. **Node.js 20+**, npm, and Wrangler CLI

Install Wrangler globally if you haven't already:

```bash
npm install -g wrangler
wrangler login
```

---

## Step 1: Clone & Install

```bash
git clone https://github.com/mekunclaw/calendude.git
cd calendude
npm install
npm run cf-typegen
```

The `cf-typegen` step generates TypeScript types for your bindings (D1, KV, secrets) based on your `wrangler.jsonc`.

---

## Step 2: D1 Database

Create the D1 database and apply migrations:

```bash
# Create the database
wrangler d1 create calendude-db

# The command outputs a database_id. Copy it.

# Update wrangler.jsonc with the new database_id
# In the "d1_databases" section, replace the database_id value

# Apply the core schema migration
wrangler d1 execute calendude-db --file=migrations/001_core.sql --remote
```

The schema creates these tables:
- **users** — Calendar owners (identified by Line user ID)
- **calendar_accounts** — OAuth tokens for Google and Microsoft accounts
- **synced_events** — Cached calendar events (kept current by cron sync)
- **conversations** — Active scheduling sessions with clients
- **messages** — Full message history per conversation
- **pending_approvals** — Booking requests awaiting owner approval
- **guardrail_logs** — Audit log of all safety triggers

---

## Step 3: Google Calendar OAuth

1. Go to [Google Cloud Console](https://console.cloud.google.com/) → **APIs & Services** → **Credentials**
2. Click **Create Credentials** → **OAuth 2.0 Client ID**
3. Application type: **Web application**
4. Name: `Calendude`
5. Add authorized redirect URI:
   ```
   https://calendude.YOUR_SUBDOMAIN.workers.dev/auth/google/callback
   ```
6. Click **Create**
7. On the same page, go to **Enabled APIs & Services** → **+ Enable APIs & Services**
8. Search for **Google Calendar API** → Enable it
9. Save the **Client ID** and **Client Secret** — you'll need them in Step 7

> **Important:** For production, you must also publish your OAuth consent screen and add test users, or submit it for verification.

---

## Step 4: Microsoft 365 OAuth

1. Go to [Azure Portal](https://portal.azure.com/) → **Microsoft Entra ID** → **App registrations** → **New registration**
2. Name: `Calendude`
3. Supported account types: **Accounts in any organizational directory (Any Microsoft Entra ID tenant - Multitenant) and personal Microsoft accounts (e.g. Skype, Xbox)**
4. Redirect URI: **Web** → `https://calendude.YOUR_SUBDOMAIN.workers.dev/auth/microsoft/callback`
5. Click **Register**
6. Navigate to **API Permissions** → **Add a permission** → **Microsoft Graph** → **Delegated permissions**
7. Add these permissions:
   - `Calendars.ReadWrite`
   - `offline_access`
8. Click **Grant admin consent** (if you're the tenant admin)
9. Navigate to **Certificates & secrets** → **New client secret**
10. Save the **Application (client) ID** and the **Client Secret value** — you'll need them in Step 7

---

## Step 5: Line Messaging API

1. Go to [Line Developers Console](https://developers.line.biz/console/)
2. Create a **Provider** → Within it, create a **Messaging API** channel
3. Once created, note these values from the **Messaging API** tab:
   - **Channel ID**
   - **Channel Secret**
   - **Channel Access Token** (click "Issue" if none exists)
4. Set the **Webhook URL**:
   ```
   https://calendude.YOUR_SUBDOMAIN.workers.dev/webhook
   ```
5. Under **Line Official Account features**, disable **Auto-reply messages** (the bot handles all replies)
6. Under **Greeting messages**, disable it as well
7. If you want the bot to work in group chats: enable **Allow bot to join group chats** under **Messaging API** settings

---

## Step 6: Ollama Cloud

1. Sign up at [ollama.com](https://ollama.com)
2. Navigate to **API Keys** and create a new key
3. Note the **API Key** and **Endpoint URL** (typically `https://api.ollama.com/v1/chat/completions`)
4. Verify the model `deepseek-v4-pro` is available in your account

---

## Step 7: Environment Variables & Secrets

Set all secrets via Wrangler. These are bound to the Worker at deploy time and accessible via `env.SECRET_NAME` in your code.

```bash
# Ollama Cloud
wrangler secret put OLLAMA_API_KEY
wrangler secret put OLLAMA_ENDPOINT

# Line Messaging API
wrangler secret put LINE_CHANNEL_ACCESS_TOKEN
wrangler secret put LINE_CHANNEL_SECRET

# Google OAuth
wrangler secret put GOOGLE_CLIENT_ID
wrangler secret put GOOGLE_CLIENT_SECRET
wrangler secret put GOOGLE_REDIRECT_URI

# Microsoft OAuth
wrangler secret put MICROSOFT_CLIENT_ID
wrangler secret put MICROSOFT_CLIENT_SECRET
wrangler secret put MICROSOFT_REDIRECT_URI
```

### Environment Variables Reference

| Variable | Where to get it |
|---|---|
| `OLLAMA_API_KEY` | ollama.com → API Keys → Create Key |
| `OLLAMA_ENDPOINT` | ollama.com → API endpoint URL (e.g., `https://api.ollama.com/v1/chat/completions`) |
| `LINE_CHANNEL_ACCESS_TOKEN` | Line Developers → Messaging API tab → Channel Access Token |
| `LINE_CHANNEL_SECRET` | Line Developers → Messaging API tab → Channel Secret |
| `GOOGLE_CLIENT_ID` | Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client ID |
| `GOOGLE_CLIENT_SECRET` | Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client Secret |
| `GOOGLE_REDIRECT_URI` | `https://calendude.YOUR_SUBDOMAIN.workers.dev/auth/google/callback` |
| `MICROSOFT_CLIENT_ID` | Azure Portal → App Registration → Overview → Application (client) ID |
| `MICROSOFT_CLIENT_SECRET` | Azure Portal → App Registration → Certificates & secrets → Client Secret value |
| `MICROSOFT_REDIRECT_URI` | `https://calendude.YOUR_SUBDOMAIN.workers.dev/auth/microsoft/callback` |

> **Note:** Replace `YOUR_SUBDOMAIN` with your actual Workers subdomain (or custom domain if configured). The default Workers subdomain is `calendude.YOUR_ACCOUNT.workers.dev`.

---

## Step 8: Deploy

### First deployment

```bash
# Deploy the Worker
wrangler deploy
```

Wrangler will upload the Worker, bind the D1 database, attach secrets, and serve the static assets from `./public`.

### Verify deployment

```bash
# Check the health / dashboard status endpoint
curl https://calendude.YOUR_SUBDOMAIN.workers.dev/dashboard/status
```

Expected response: `[]` (no calendar accounts connected yet — that comes next).

### Verify the dashboard page

Open `https://calendude.YOUR_SUBDOMAIN.workers.dev/index.html` in your browser. You should see the Calendude dashboard with:
- Google Calendar connect button
- Microsoft Calendar connect button
- Connection status area
- Recent bookings log

---

## Step 9: Connect Your Calendars

1. Open `https://calendude.YOUR_SUBDOMAIN.workers.dev/index.html` in a browser
2. Click **Connect Google Calendar** — you'll be redirected to Google's OAuth consent screen
3. Authorize Calendude to read your calendar events
4. After redirect, you should see "Google Calendar connected!"
5. Repeat with **Connect Microsoft Calendar** for your Outlook / Microsoft 365 calendar
6. Refresh the status dashboard — you should see both providers listed with `active: true`

Verify with:

```bash
curl https://calendude.YOUR_SUBDOMAIN.workers.dev/dashboard/status
```

Expected: both Google and Microsoft accounts appear with status info.

---

## Step 10: Test with Line

1. In the Line Developers Console, scan the **QR code** for your bot to add it as a friend
2. Send a test message: **"Are you free tomorrow?"**
3. The bot should respond with available time slots
4. Send: **"Let's meet Friday 2pm 30 min"**
5. You should receive a Line message with a booking confirmation or approval request
6. If approval mode is set to `confirm`, you'll get a push message with "approve" / "deny" options

### Quick Test

| Message | Expected Response |
|---|---|
| `help` | Lists available commands |
| `Are you free Tuesday?` | Shows available slots on Tuesday |
| `Let's meet tomorrow 10am 30 min` | Confirms booking or proposes alternatives |
| `What's booked?` | Lists your upcoming bookings |
| `Cancel our meeting` | Cancels most recent booking |

---

## Continuous Deployment (CI/CD)

This repo includes a GitHub Actions workflow at `.github/workflows/deploy.yml`. It:

1. Runs tests on every push and PR to `main`
2. Deploys to Cloudflare on push to `main` (after tests pass)

### Required GitHub Secrets

Set these in your GitHub repo: **Settings** → **Secrets and variables** → **Actions** → **New repository secret**:

| Secret Name | Where to get it |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare Dashboard → My Profile → API Tokens → Create Token → "Edit Cloudflare Workers" template |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare Dashboard → Overview → Account ID (right sidebar) |
| `OLLAMA_API_KEY` | (same as Step 7) |
| `OLLAMA_ENDPOINT` | (same as Step 7) |
| `LINE_CHANNEL_ACCESS_TOKEN` | (same as Step 7) |
| `LINE_CHANNEL_SECRET` | (same as Step 7) |
| `GOOGLE_CLIENT_ID` | (same as Step 7) |
| `GOOGLE_CLIENT_SECRET` | (same as Step 7) |
| `GOOGLE_REDIRECT_URI` | (same as Step 7) |
| `MICROSOFT_CLIENT_ID` | (same as Step 7) |
| `MICROSOFT_CLIENT_SECRET` | (same as Step 7) |
| `MICROSOFT_REDIRECT_URI` | (same as Step 7) |

---

## Troubleshooting

### Line bot not responding
- Verify the webhook URL in Line Developers Console points to `https://calendude.YOUR_SUBDOMAIN.workers.dev/webhook`
- Check that the Worker deployed successfully: `wrangler deploy --dry-run`
- Verify `LINE_CHANNEL_ACCESS_TOKEN` and `LINE_CHANNEL_SECRET` are set correctly
- Check that "Auto-reply messages" is disabled (the bot handles all replies)

### Calendar not syncing
- The cron trigger runs every minute — wait ~60 seconds after connecting
- Check token expiry: re-connect via the dashboard if tokens expired
- Verify calendar accounts exist in D1:
  ```bash
  wrangler d1 execute calendude-db --command="SELECT * FROM calendar_accounts" --remote
  ```
- Check for sync errors in Worker logs: Cloudflare Dashboard → Workers & Pages → calendude → Logs

### OAuth callback fails
- Verify the redirect URI in Google Cloud Console / Azure Portal matches **exactly** (including trailing slash or lack thereof)
- The redirect URI must use `https://` (not `http://`)
- If using a custom domain, ensure it's registered in both OAuth providers

### LLM not working / generic responses
- Check that `OLLAMA_API_KEY` and `OLLAMA_ENDPOINT` are set and valid
- Verify the model `deepseek-v4-pro` is available in your Ollama Cloud account
- The system currently uses a mock/fallback LLM implementation — real Ollama calls are ready to enable by uncommenting in `src/guardrails/llm-client.ts`

### Wrangler authentication issues
```bash
wrangler login                # Re-authenticate
wrangler whoami               # Verify you're logged into the right account
```

---

## Development

### Run locally

```bash
# Start the Worker in dev mode
npm run dev

# Run with local D1 (requires local database)
wrangler d1 execute calendude-db --local --file=migrations/001_core.sql
wrangler dev --local
```

### Run tests

```bash
# Run all tests
npm test

# Run with watch mode
npm test -- --watch

# Run a specific test file
npm test -- test/schedule-engine.test.ts
```

### Project Structure

```
calendude/
├── src/
│   ├── index.ts                    # Main Worker entry point (routing + L5 actions)
│   ├── types/
│   │   └── index.ts                # All TypeScript types and interfaces
│   ├── adapters/
│   │   ├── provider.ts             # CalendarAdapter interface
│   │   ├── google.ts               # Google Calendar API adapter
│   │   ├── microsoft.ts            # Microsoft Graph API adapter
│   │   └── sync.ts                 # Cron-powered calendar sync logic
│   ├── guardrails/
│   │   ├── pipeline.ts             # 7-layer guardrail orchestration
│   │   ├── classifier.ts           # L1: Intent pre-classification
│   │   ├── sanitizer.ts            # L2: Input sanitization
│   │   ├── llm-client.ts           # L3: LLM intent extraction
│   │   ├── validator.ts            # L4: Post-LLM validation
│   │   ├── response.ts             # L6: Response generation
│   │   └── output-sanitizer.ts     # L7: Output sanitization
│   └── lib/
│       └── schedule-engine.ts      # Deterministic slot computation
├── test/
│   ├── guardrails.test.ts          # Guardrail pipeline tests
│   ├── schedule-engine.test.ts     # Schedule engine tests
│   └── adapters.test.ts            # Adapter tests
├── migrations/
│   └── 001_core.sql                # D1 schema migration
├── public/
│   └── index.html                  # Dashboard static page
├── docs/
│   ├── DESIGN.md                   # Full design document
│   └── SETUP.md                    # This file
├── wrangler.jsonc                  # Wrangler configuration
├── tsconfig.json                   # TypeScript config
├── package.json
└── .github/
    └── workflows/
        └── deploy.yml              # CI/CD pipeline
```

---

## Scaling & Production Notes

### Cron Sync Frequency
The cron trigger runs every minute (`"* * * * *"` in `wrangler.jsonc`). This keeps `synced_events` current so scheduling decisions are accurate. For lower API usage, you can change to every 5 minutes (`"*/5 * * * *"`).

### Token Refresh
Calendar tokens are proactively refreshed when they're within 10 minutes of expiry. The refresh flow stores new tokens in D1 transparently.

### LLM Guardrails
The 7-layer harness ensures:
- **L1:** Only scheduling messages reach the LLM
- **L2:** Prompt injections are stripped before the LLM sees input
- **L3:** LLM outputs structured JSON only (no free text mutations)
- **L4:** All LLM output is validated against a Zod schema
- **L5:** 100% of state mutations happen in deterministic TypeScript code — the LLM literally cannot write to D1 or create calendar events
- **L6:** Response text is generated from templates or constrained LLM calls
- **L7:** Output is sanitized for PII, tokens, URLs, and injection patterns

### Cost Estimation
- **Cloudflare Workers:** 10M requests/month free tier
- **Cloudflare D1:** 5GB storage, 5M reads/month free
- **Ollama Cloud:** Usage-based (intent extraction ~300 tokens per call)
- **Line Messaging API:** Free for basic messaging

---

## License

MIT
