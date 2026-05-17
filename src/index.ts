/**
 * Calendude — Main Worker Entry Point
 *
 * Routes:
 *   POST /webhook          — Line webhook (incoming messages)
 *   POST /webhook/line     — Line webhook (alias)
 *   GET  /auth/google      — Start Google OAuth
 *   GET  /auth/google/callback — Google OAuth callback
 *   GET  /auth/microsoft      — Start Microsoft OAuth
 *   GET  /auth/microsoft/callback — Microsoft OAuth callback
 *   GET  /dashboard/status     — Connection status (JSON)
 *   GET  /dashboard/bookings   — Recent bookings (JSON)
 *   POST /cron/sync        — Calendar sync trigger (called by cron)
 *   POST /approve/:id      — Owner approves a booking
 *   POST /deny/:id         — Owner denies a booking
 */

import type { Env, LineWebhookBody, LineWebhookEvent, ActionResult } from './types';

import { processMessage, processActionResult } from './guardrails/pipeline';
import { syncAllCalendars, getBusyWindowsForUser } from './adapters/sync';
import { googleAdapter } from './adapters/google';
import { microsoftAdapter } from './adapters/microsoft';
import { findBestSlot, getNextFreeSlots } from './lib/schedule-engine';

// ─── Helpers ───
function uuid(): string {
  return crypto.randomUUID();
}

function now(): number {
  return Date.now();
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function replyToLine(
  env: Env,
  replyToken: string,
  text: string,
): Promise<void> {
  await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}`,
    },
    body: JSON.stringify({
      replyToken,
      messages: [{ type: 'text', text }],
    }),
  });
}

async function pushToLine(env: Env, lineUserId: string, text: string): Promise<void> {
  await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}`,
    },
    body: JSON.stringify({
      to: lineUserId,
      messages: [{ type: 'text', text }],
    }),
  });
}

// ─── L5: Deterministic Action Handler ───
// LLM NEVER touches this code. Pure TypeScript, all mutations concentrated here.

async function handleBookIntent(
  env: Env,
  userId: string,
  clientLineId: string,
  params: { day: string | null; time: string | null; duration_minutes: number | null; week: string | null },
): Promise<ActionResult> {
  const owner = await env.DB.prepare(
    'SELECT * FROM users WHERE id = ?',
  ).bind(userId).first();

  if (!owner) {
    return { type: 'error', message: 'Owner not found' };
  }

  // Resolve date + time
  const now = new Date();
  const duration = params.duration_minutes ?? 30;
  const targetDate = resolveDate(params.day ?? 'today', params.week ?? 'this');
  const targetTime = params.time ?? '10:00';
  const [hours, minutes] = targetTime.split(':').map(Number);
  targetDate.setHours(hours, minutes, 0, 0);
  const slotEnd = new Date(targetDate.getTime() + duration * 60000);

  // Get busy windows from all synced calendars
  const busyWindows = await getBusyWindowsForUser(
    env,
    userId,
    new Date(now.getTime() - 86400000),
    new Date(now.getTime() + 90 * 86400000),
  );

  // Run scheduling engine
  const result = findBestSlot(
    {
      userId,
      preferredDate: targetDate,
      preferredTime: targetTime,
      durationMinutes: duration,
    },
    busyWindows,
  );

  if (result.success && result.slot) {
    // Create pending approval
    const approvalId = uuid();
    await env.DB.prepare(`
      INSERT INTO pending_approvals (id, user_id, conversation_id, client_line_id,
        client_display_name, proposed_start, proposed_end, summary, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
    `).bind(
      approvalId,
      userId,
      'pending-' + uuid(),
      clientLineId,
      'Client',
      result.slot.start.getTime(),
      result.slot.end.getTime(),
      `Meeting with Client, ${duration}min`,
      now(),
    ).run();

    // Notify owner via Line
    if (owner.approval_mode !== 'auto') {
      const slotStr = formatSlot(result.slot);
      await pushToLine(
        env,
        (owner as Record<string, string>).line_user_id,
        `New booking request: Client wants ${slotStr} (${duration}min). Reply "approve ${approvalId}" or "deny ${approvalId}"`,
      );
    }

    return {
      type: 'booked',
      message: `Confirmed! ${formatSlot(result.slot)}. See you then!`,
      slots: [result.slot],
      approvalId: owner.approval_mode !== 'auto' ? approvalId : undefined,
    };
  }

  // No exact match — propose alternatives
  if (result.alternatives && result.alternatives.length > 0) {
    return {
      type: 'alternatives',
      message: formatAlternatives(result.alternatives),
      slots: result.alternatives,
    };
  }

  // Fully booked — escalate to owner
  const slotStr = `${params.day ?? 'requested day'} at ${targetTime}, ${duration}min`;
  await pushToLine(
    env,
    (owner as Record<string, string>).line_user_id,
    `⚠️ Fully booked: Client wants ${slotStr} but no matching slot found. Want me to suggest a reschedule? Reply "reschedule" to free up a slot.`,
  );

  return {
    type: 'escalated',
    message:
      `I'm fully booked for that timeframe. I've notified ${owner.display_name ?? 'the owner'} and they'll get back to you.`,
  };
}

async function handleCancelIntent(
  env: Env,
  userId: string,
  clientLineId: string,
): Promise<ActionResult> {
  // Find active bookings for this client + user
  const bookings = await env.DB.prepare(`
    SELECT * FROM pending_approvals
    WHERE user_id = ? AND client_line_id = ? AND status = 'approved'
    ORDER BY created_at DESC LIMIT 1
  `).bind(userId, clientLineId).all();

  if (bookings.results.length === 0) {
    return { type: 'error', message: "I couldn't find any active bookings to cancel." };
  }

  const booking = bookings.results[0] as Record<string, unknown>;
  await env.DB.prepare(
    'UPDATE pending_approvals SET status = ?, resolved_at = ? WHERE id = ?',
  ).bind('denied', now(), booking.id).run();

  const startTime = new Date(Number(booking.proposed_start));
  return {
    type: 'cancelled',
    message: `Cancelled your meeting on ${startTime.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}. Let me know if you'd like to reschedule!`,
  };
}

async function handleAvailabilityIntent(
  env: Env,
  userId: string,
  params: { day: string | null; duration_minutes: number | null },
): Promise<ActionResult> {
  const duration = params.duration_minutes ?? 30;
  const nowTime = new Date();
  const targetDate = params.day
    ? resolveDate(params.day, 'this')
    : nowTime;

  const busyWindows = await getBusyWindowsForUser(
    env, userId,
    new Date(nowTime.getTime()),
    new Date(nowTime.getTime() + 14 * 86400000),
  );

  const slots = getNextFreeSlots(busyWindows, duration, 5, targetDate);

  if (slots.length === 0) {
    return { type: 'conflict', message: "I don't see any availability in the next 2 weeks. The owner will reach out." };
  }

  return { type: 'availability', message: formatAvailability(slots), slots };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    // ─── Cron Trigger: Calendar Sync ───
    if (path === '/cron/sync' && method === 'POST') {
      const result = await syncAllCalendars(env);
      return json(result);
    }

    // ─── OAuth: Google ───
    if (path === '/auth/google' && method === 'GET') {
      const authUrl = googleAdapter.getAuthUrl(env);
      return Response.redirect(authUrl, 302);
    }

    if (path === '/auth/google/callback' && method === 'GET') {
      const code = url.searchParams.get('code');
      if (!code) return json({ error: 'Missing code' }, 400);

      const tokens = await googleAdapter.exchangeCode(env, code);
      const userId = url.searchParams.get('state') ?? 'default-user';

      // Create or update user
      await env.DB.prepare(`
        INSERT OR IGNORE INTO users (id, line_user_id, display_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `).bind(userId, userId, 'User', now(), now()).run();

      // Store calendar account
      await env.DB.prepare(`
        INSERT INTO calendar_accounts (id, user_id, provider, email, access_token, refresh_token, token_expires_at, calendar_id, created_at)
        VALUES (?, ?, 'google', ?, ?, ?, ?, 'primary', ?)
      `).bind(
        uuid(), userId, 'user@gmail.com',
        tokens.access_token, tokens.refresh_token ?? null,
        tokens.expires_in ? now() + tokens.expires_in * 1000 : null,
        now(),
      ).run();

      return new Response('Google Calendar connected! You can close this window.', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }

    // ─── OAuth: Microsoft ───
    if (path === '/auth/microsoft' && method === 'GET') {
      const authUrl = microsoftAdapter.getAuthUrl(env);
      return Response.redirect(authUrl, 302);
    }

    if (path === '/auth/microsoft/callback' && method === 'GET') {
      const code = url.searchParams.get('code');
      if (!code) return json({ error: 'Missing code' }, 400);

      const tokens = await microsoftAdapter.exchangeCode(env, code);
      const userId = url.searchParams.get('state') ?? 'default-user';

      await env.DB.prepare(`
        INSERT OR IGNORE INTO users (id, line_user_id, display_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `).bind(userId, userId, 'User', now(), now()).run();

      await env.DB.prepare(`
        INSERT INTO calendar_accounts (id, user_id, provider, email, access_token, refresh_token, token_expires_at, calendar_id, created_at)
        VALUES (?, ?, 'microsoft', ?, ?, ?, ?, 'primary', ?)
      `).bind(
        uuid(), userId, 'user@outlook.com',
        tokens.access_token, tokens.refresh_token ?? null,
        tokens.expires_in ? now() + tokens.expires_in * 1000 : null,
        now(),
      ).run();

      return new Response('Microsoft Calendar connected! You can close this window.', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }

    // ─── Dashboard: Connection Status ───
    if (path === '/dashboard/status' && method === 'GET') {
      const accounts = await env.DB.prepare(`
        SELECT provider, email, is_active, last_synced_at
        FROM calendar_accounts ORDER BY provider, email
      `).all();

      const statuses = (accounts.results as Record<string, unknown>[]).map((a) => ({
        provider: a.provider,
        email: a.email,
        active: Boolean(a.is_active),
        lastSynced: a.last_synced_at
          ? new Date(Number(a.last_synced_at)).toISOString()
          : null,
        healthy: a.last_synced_at
          ? (now() - Number(a.last_synced_at)) < 900000 // <15 min
          : false,
      }));

      return json(statuses);
    }

    // ─── Dashboard: Recent Bookings ───
    if (path === '/dashboard/bookings' && method === 'GET') {
      const bookings = await env.DB.prepare(`
        SELECT client_display_name, proposed_start, proposed_end, summary, status, created_at
        FROM pending_approvals
        ORDER BY created_at DESC LIMIT 20
      `).all();

      return json(bookings.results);
    }

    // ─── Approval Actions ───
    if (path.startsWith('/approve/') && method === 'POST') {
      const approvalId = path.split('/')[2];
      const approval = await env.DB.prepare(
        'SELECT * FROM pending_approvals WHERE id = ? AND status = ?',
      ).bind(approvalId, 'pending').first();

      if (!approval) return json({ error: 'Approval not found' }, 404);

      const a = approval as Record<string, unknown>;
      await env.DB.prepare(
        'UPDATE pending_approvals SET status = ?, resolved_at = ? WHERE id = ?',
      ).bind('approved', now(), approvalId).run();

      // Create event in Google/Microsoft calendar
      const account = await env.DB.prepare(
        'SELECT * FROM calendar_accounts WHERE user_id = ? AND is_active = 1 LIMIT 1',
      ).bind(a.user_id).first();

      if (account) {
        const acct = account as Record<string, unknown>;
        try {
          if (acct.provider === 'google') {
            await googleAdapter.createEvent(env, acct as never, {
              title: String(a.summary ?? 'Meeting'),
              start: new Date(Number(a.proposed_start)),
              end: new Date(Number(a.proposed_end)),
              timezone: 'Asia/Bangkok',
            });
          } else {
            await microsoftAdapter.createEvent(env, acct as never, {
              title: String(a.summary ?? 'Meeting'),
              start: new Date(Number(a.proposed_start)),
              end: new Date(Number(a.proposed_end)),
              timezone: 'Asia/Bangkok',
            });
          }
        } catch {
          // Event creation failed but approval is marked — log and continue
        }
      }

      // Notify client
      await pushToLine(env, String(a.client_line_id), 'Your meeting has been confirmed! 📅');

      return json({ status: 'approved' });
    }

    if (path.startsWith('/deny/') && method === 'POST') {
      const approvalId = path.split('/')[2];
      await env.DB.prepare(
        'UPDATE pending_approvals SET status = ?, resolved_at = ? WHERE id = ?',
      ).bind('denied', now(), approvalId).run();

      return json({ status: 'denied' });
    }

    // ─── Line Webhook ───
    if ((path === '/webhook' || path === '/webhook/line') && method === 'POST') {
      const signature = request.headers.get('x-line-signature') ?? '';
      // TODO: Verify LINE signature with env.LINE_CHANNEL_SECRET

      const body = await request.json() as LineWebhookBody;

      for (const event of body.events) {
        if (event.type !== 'message' || event.message.type !== 'text') continue;

        const clientLineId = event.source.userId;
        const messageText = event.message.text;
        const replyToken = event.replyToken;

        // Find or create user by Line ID
        const user = await env.DB.prepare(
          'SELECT * FROM users WHERE line_user_id = ?',
        ).bind(clientLineId).first() as Record<string, unknown> | null;

        if (!user) {
          // New user — send welcome message
          await replyToLine(
            env, replyToken,
            'Welcome to Calendude! Connect your calendar at: YOUR_DASHBOARD_URL',
          );
          continue;
        }

        const userId = String(user.id);
        const ownerName = String(user.display_name ?? 'User');

        // Run guardrail pipeline (L1 → L2 → L3 → L4)
        const pipelineResult = await processMessage(
          env, messageText, ownerName, 'Client', clientLineId,
        );

        // If blocked or rejected at L1/L2/L3/L4, send response and continue
        if (pipelineResult.blocked || pipelineResult.extractedIntent.intent === 'rejected') {
          await replyToLine(env, replyToken, pipelineResult.response);
          continue;
        }

        // ─── L5: Deterministic Action ───
        const intent = pipelineResult.extractedIntent;
        let actionResult: ActionResult;

        switch (intent.intent) {
          case 'book':
            actionResult = await handleBookIntent(
              env, userId, clientLineId, intent.params,
            );
            break;

          case 'cancel':
            actionResult = await handleCancelIntent(env, userId, clientLineId);
            break;

          case 'check_availability':
            actionResult = await handleAvailabilityIntent(
              env, userId, intent.params,
            );
            break;

          case 'list_bookings': {
            const bookings = await env.DB.prepare(`
              SELECT proposed_start, proposed_end, summary, status
              FROM pending_approvals
              WHERE client_line_id = ? AND status IN ('approved', 'pending')
              ORDER BY proposed_start
            `).bind(clientLineId).all();

            if (bookings.results.length === 0) {
              actionResult = { type: 'availability', message: "You don't have any upcoming bookings." };
            } else {
              const formatted = (bookings.results as Record<string, unknown>[]).map((b) =>
                `- ${new Date(Number(b.proposed_start)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} at ${new Date(Number(b.proposed_start)).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })} (${b.status})`,
              ).join('\n');
              actionResult = { type: 'availability', message: `Your bookings:\n${formatted}` };
            }
            break;
          }

          case 'help':
            actionResult = {
              type: 'availability',
              message:
                `I'm ${ownerName}'s scheduling assistant. You can:\n` +
                '• "Are you free Tuesday?" — check availability\n' +
                '• "Let\'s meet Friday 2pm 30 min" — book a meeting\n' +
                '• "Cancel our meeting" — cancel a booking\n' +
                '• "What\'s booked?" — see your bookings',
            };
            break;

          default:
            actionResult = {
              type: 'error',
              message: "I didn't quite catch that. Try: 'Are you free Tuesday at 3pm?'",
            };
        }

        // ─── L6 + L7: Response Generation + Output Sanitization ───
        const finalResponse = processActionResult(actionResult, ownerName, 'Client');

        // ─── Send reply to Line ───
        await replyToLine(env, replyToken, finalResponse);

        // Log to guardrail_logs if needed
        // (skipped for now — add when audit is needed)
      }

      return new Response('OK', { status: 200 });
    }

    // ─── 404 ───
    return new Response('Not Found', { status: 404 });
  },
};

// ─── Date Resolution Helpers ───
function resolveDate(day: string, week: string): Date {
  const now = new Date();
  const days: Record<string, number> = {
    sunday: 0, monday: 1, tuesday: 2, wednesday: 3,
    thursday: 4, friday: 5, saturday: 6,
  };

  const short: Record<string, string> = {
    sun: 'sunday', mon: 'monday', tue: 'tuesday', wed: 'wednesday',
    thu: 'thursday', fri: 'friday', sat: 'saturday',
  };

  const dayName = short[day.toLowerCase()] ?? day.toLowerCase();

  if (dayName === 'today') return now;
  if (dayName === 'tomorrow') {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    return d;
  }

  const targetDay = days[dayName];
  if (targetDay === undefined) return now;

  const today = now.getDay();
  let diff = targetDay - today;

  if (week === 'next') {
    diff += 7;
  } else if (diff < 0) {
    diff += 7; // this week, already passed → next occurrence
  } else if (diff === 0 && now.getHours() > 22) {
    diff = 7; // today but after hours → next week
  }

  const result = new Date(now);
  result.setDate(result.getDate() + diff);
  return result;
}

function formatSlot(slot: { start: Date; end: Date }): string {
  const day = slot.start.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  const startTime = slot.start.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  const endTime = slot.end.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  return `${day} at ${startTime}–${endTime}`;
}

function formatAlternatives(slots: { start: Date; end: Date }[]): string {
  const lines = slots.map(
    (s, i) => `${i + 1}. ${formatSlot(s)}`,
  );
  return `The requested time isn't available, but here are some alternatives:\n${lines.join('\n')}\nAny of these work?`;
}

function formatAvailability(slots: { start: Date; end: Date }[]): string {
  if (slots.length === 0) return "I don't see any availability in the near future.";
  const lines = slots.map((s) => `• ${formatSlot(s)}`);
  return `Here's what's available:\n${lines.join('\n')}`;
}
