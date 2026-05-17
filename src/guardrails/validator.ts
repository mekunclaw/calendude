/**
 * Layer 4: Post-LLM Validation
 *
 * Validates the LLM's output against the ExtractedIntent schema
 * using simple type guards (no Zod). Enforces business bounds
 * on dates, times, durations, etc.
 */

import { ALLOWED_INTENTS } from '../types';
import type { ExtractedIntent, AllowedIntent, IntentParams } from '../types';

// ─── Constants ───
const VALID_DAYS = new Set([
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
  'saturday', 'sunday', 'today', 'tomorrow',
]);

const VALID_DURATIONS = new Set([15, 30, 45, 60, 90]);
const DURATION_MIN = 5;
const DURATION_MAX = 240;
const TIME_EARLIEST = '06:00';
const TIME_LATEST = '22:00';

const REJECTED_DEFAULT: ExtractedIntent = {
  intent: 'rejected',
  confidence: 0,
  params: { day: null, time: null, duration_minutes: null, week: null, date: null },
  response_hint: null,
};

// ─── Guard Helpers ───

function isString(v: unknown): v is string {
  return typeof v === 'string';
}

function isNumber(v: unknown): v is number {
  return typeof v === 'number' && !Number.isNaN(v);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// ─── Field Validators ───

function validateIntentField(raw: unknown): AllowedIntent | null {
  if (!isString(raw)) return null;
  // TypeScript ensures ALLOWED_INTENTS is readonly tuple, so cast is safe
  if ((ALLOWED_INTENTS as readonly string[]).includes(raw)) {
    return raw as AllowedIntent;
  }
  return null;
}

function validateConfidence(raw: unknown): number | null {
  if (!isNumber(raw)) return null;
  if (raw < 0 || raw > 1) return null;
  return raw;
}

function validateDay(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (!isString(raw)) return null;
  const lower = raw.toLowerCase().trim();
  return VALID_DAYS.has(lower) ? lower : null;
}

function validateTime(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (!isString(raw)) return null;
  // Must be HH:MM format
  if (!/^\d{2}:\d{2}$/.test(raw)) return null;
  const [h, m] = raw.split(':').map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  // Business hours bounds: 06:00-22:00
  const totalMinutes = h * 60 + m;
  const earliest = 6 * 60;   // 06:00
  const latest = 22 * 60;    // 22:00
  if (totalMinutes < earliest || totalMinutes > latest) return null;
  return raw;
}

function validateDuration(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (!isNumber(raw)) return null;
  if (!Number.isInteger(raw)) return null;
  if (raw < DURATION_MIN || raw > DURATION_MAX) return null;
  return raw;
}

function validateWeek(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (!isString(raw)) return null;
  const lower = raw.toLowerCase().trim();
  if (lower === 'this' || lower === 'next') return lower;
  return null;
}

function validateDate(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (!isString(raw)) return null;
  // Must be YYYY-MM-DD
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const parsed = new Date(raw + 'T00:00:00Z');
  if (isNaN(parsed.getTime())) return null;
  // Max 90 days from now
  const now = new Date();
  const maxDate = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
  if (parsed < now || parsed > maxDate) return null;
  return raw;
}

// ─── Params Validator ───

function validateParams(raw: unknown): IntentParams {
  const defaults: IntentParams = { day: null, time: null, duration_minutes: null, week: null, date: null };

  if (!isRecord(raw)) return defaults;

  return {
    day: validateDay(raw.day),
    time: validateTime(raw.time),
    duration_minutes: validateDuration(raw.duration_minutes),
    week: validateWeek(raw.week),
    date: validateDate(raw.date),
  };
}

// ─── Main Export ───

/**
 * Validate a raw value against the ExtractedIntent schema.
 * Returns the validated intent or a 'rejected' default on failure.
 */
export function validateIntent(raw: unknown): ExtractedIntent {
  if (!isRecord(raw)) {
    return REJECTED_DEFAULT;
  }

  const intent = validateIntentField(raw.intent);
  if (intent === null) {
    return REJECTED_DEFAULT;
  }

  const confidence = validateConfidence(raw.confidence);
  if (confidence === null) {
    return { ...REJECTED_DEFAULT, intent: 'rejected', confidence: 0 };
  }

  // If LLM explicitly returns 'rejected', honor it
  if (intent === 'rejected') {
    return {
      intent: 'rejected',
      confidence,
      params: { day: null, time: null, duration_minutes: null, week: null, date: null },
      response_hint: null,
    };
  }

  return {
    intent,
    confidence,
    params: validateParams(raw.params),
    response_hint: isString(raw.response_hint) ? raw.response_hint : null,
  };
}
