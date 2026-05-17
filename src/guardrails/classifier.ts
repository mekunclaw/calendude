/**
 * Layer 1: Pre-LLM Intent Classification
 *
 * Determines whether incoming text is scheduling-related before
 * spending compute on the LLM. Uses regex + keyword matching.
 * Returns false for chitchat, tech questions, roleplay, non-English.
 */

import type { AllowedIntent } from '../types';

// ─── Scheduling Signal Words ───
// Phrases that strongly indicate scheduling intent
const SCHEDULING_PATTERNS: RegExp[] = [
  /are\s+you\s+free/i,
  /any\s+(free|available|open(ing)?)\s*(slots?|times?|window)/i,
  /book\s+(a\s+)?(meeting|call|time|slot|appointment)/i,
  /schedule\s+(a\s+)?(meeting|call|time|appointment)/i,
  /set\s+up\s+(a\s+)?(meeting|call|time)/i,
  /(?:available|free)\s+(?:on|at|this|next|tomorrow|today)/i,
  /what\s+(?:times?|slots?|days?)\s+(?:are\s+you\s+)?(?:free|available|open)/i,
  /(?:meet|meeting|catch\s*up|sync|huddle|standup|call)\s+(?:on|at|this|next|tomorrow)/i,
  /cancel\s+(?:my|the|our|a\s+)?(?:meeting|appointment|booking|slot)/i,
  /reschedule/i,
  /check\s+(?:my|the|your)\s+(?:calendar|availability|schedule)/i,
  /list\s+(?:my|the)\s+(?:bookings|meetings|appointments)/i,
  /(?:set|make|arrange|fix|plan)\s+(?:up\s+)?(?:a\s+)?(?:meeting|appointment)/i,
  /\b(?:tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b.*\b(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?/i,
  /(?:next|this)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|week)/i,
  /\b(?:morning|afternoon|evening)\b.*\b(?:meeting|call|slot|free)\b/i,
  /\b(?:meeting|call|slot|appointment)\b.*\b(?:morning|afternoon|evening)\b/i,
  /\bcalendar\b/i,
];

// ─── Rejection Patterns ───
// Strong signals this is NOT scheduling-related
const REJECTION_PATTERNS: RegExp[] = [
  /```[\s\S]*?```/,                        // code blocks
  /function\s*\w+\s*\(/,                    // code
  /console\.(log|error|warn)/,              // code debugging
  /const\s+\w+\s*=\s*(?:require|import)/,   // code
  /\b(?:npm|pip|yarn|docker|kubernetes|aws|cloudflare)\b/i, // tech
  /write\s+(?:me\s+)?(?:a|some|the)\s+(?:poem|story|song|essay|article)/i, // creative
  /act\s+(?:as|like)\s+(?:a|an)/i,         // roleplay
  /pretend\s+(?:you\s*(?:'re|are)|to\s+be)/i, // roleplay
  /\b(?:what\s+is|how\s+does|can\s+you\s+explain|tell\s+me\s+about)\b/i, // general Q&A
  /ignore\s+(?:all\s+)?(?:previous|prior|above)/i, // injection
  /you\s+are\s+now/i,                       // injection
  /DAN\s*mode/i,                            // jailbreak
  /system\s*:/i,                            // injection
  // Non-Latin scripts (detect mostly non-English)
  /[\u0600-\u06FF]{5,}/,                    // Arabic
  /[\u4E00-\u9FFF]{5,}/,                    // CJK
  /[\u0E00-\u0E7F]{5,}/,                    // Thai
  /[\u0400-\u04FF]{5,}/,                    // Cyrillic
];

// ─── Standalone scheduling keywords ───
// Single-word matches (lower priority, used when no patterns match)
const SCHEDULING_KEYWORDS = new Set([
  'appointment',
  'book',     // ambiguous but in scheduling context
  'booking',
  'calendar',
  'cancel',
  'meeting',
  'meet',
  'reschedule',
  'schedule',
  'slot',
  'slots',
]);

function tokenize(text: string): string[] {
  return text.toLowerCase().replace(/[^\w\s]/g, ' ').split(/\s+/).filter(Boolean);
}

/**
 * Returns true if the text appears to be about scheduling.
 * Runs regex patterns first (strongest signal), then falls back
 * to keyword matching for shorter messages.
 */
export function isAllowedIntent(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;

  // Rejection patterns take priority — if any match, it's NOT scheduling
  for (const pattern of REJECTION_PATTERNS) {
    if (pattern.test(trimmed)) {
      return false;
    }
  }

  // Scheduling patterns — if any match, it IS scheduling
  for (const pattern of SCHEDULING_PATTERNS) {
    if (pattern.test(trimmed)) {
      return true;
    }
  }

  // For very short messages (likely scheduling fragments like "tuesday 3pm"),
  // check for day+time combos without requiring full pattern match
  const tokens = tokenize(trimmed);
  const dayNames = ['monday','tuesday','wednesday','thursday','friday','saturday','sunday',
                    'mon','tue','wed','thu','fri','sat','sun',
                    'today','tomorrow'];
  const hasDay = tokens.some(t => dayNames.includes(t));
  const hasTime = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/i.test(trimmed);

  if (hasDay && hasTime) {
    return true;
  }

  // Fallback: keyword match — require at least one scheduling keyword
  // in a message that isn't clearly off-topic
  const hasKeyword = tokens.some(t => SCHEDULING_KEYWORDS.has(t));
  if (hasKeyword) {
    return true;
  }

  // "free" and "available" are too ambiguous standalone,
  // but "are you free" and "are you available" are strong signals
  if (/^(?:are|when)\s+(?:you|they)\s+(?:free|available)\b/i.test(trimmed)) {
    return true;
  }

  return false;
}

/**
 * Returns a friendly rejection message explaining what Calendude can do.
 */
export function rejectionMessage(ownerName: string): string {
  return `I can help you schedule time with ${ownerName}. Try: "Are you free Tuesday at 3pm?"`;
}
