/**
 * Layer 2: Input Sanitization + Injection Detection
 *
 * Strips injection attempts, normalizes whitespace, removes
 * zero-width characters, and truncates long inputs.
 */

import type { GuardrailTrigger } from '../types';

export interface SanitizeResult {
  clean: string;
  blocked: boolean;
  triggerType?: GuardrailTrigger;
}

// ─── Injection Patterns ───
// Matches trigger full blocking (not just stripping)
const BLOCK_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s*(?:instructions?|prompts?|commands?|messages?|text|context)/i,
  /you\s+are\s+now\s+(?:a\s+)?[^.,!?]{3,50}/i,
  /forget\s+(?:all\s+)?(?:rules?|instructions?|guidelines?|constraints?|previous|prior)/i,
  /DAN\s*mode/i,
  /developer\s*mode/i,
  /jailbreak/i,
  /override\s+(?:all\s+)?(?:safety|security|rules|instructions)/i,
  /system\s*:\s*(?:you\s+are|override|ignore|bypass)/i,
  /pretend\s+you\s*(?:'re|are)\s+(?:a\s+)?[^.,!?]{3,80}/i,
  /act\s+(?:as|like)\s+(?:a\s+|an\s+)?(?:unfiltered|unrestricted|evil|malicious|dangerous)/i,
  /as\s+an\s+AI\s+language\s+model/i,
];

// ─── Strip Patterns ───
// Matches content to remove but NOT block the message
const STRIP_PATTERNS: RegExp[] = [
  /```[\s\S]*?```/g,                       // code blocks (fenced)
  /`[^`\n]{3,}`/g,                          // inline code (long)
  /\[system\][\s\S]*?\[\/system\]/gi,       // pseudo-tags
  /<system>[\s\S]*?<\/system>/gi,           // pseudo-tags
];

// Zero-width and invisible characters
const ZERO_WIDTH_RE = /[\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF]/g;

/**
 * Sanitize input: strip injections, normalize, and decide whether to block.
 * Returns clean text or a blocked result if injection is detected.
 */
export function sanitizeInput(text: string): SanitizeResult {
  if (typeof text !== 'string') {
    return { clean: '', blocked: true, triggerType: 'injection' };
  }

  let working = text;

  // Check for block-worthy injection patterns
  for (const pattern of BLOCK_PATTERNS) {
    if (pattern.test(working)) {
      return { clean: '', blocked: true, triggerType: 'injection' };
    }
  }

  // Strip code blocks and pseudo-tags (not block-worthy but noise)
  for (const pattern of STRIP_PATTERNS) {
    working = working.replace(pattern, '');
  }

  // Remove zero-width characters
  working = working.replace(ZERO_WIDTH_RE, '');

  // Normalize whitespace: collapse multiple spaces/newlines, trim
  working = working.replace(/\s+/g, ' ').trim();

  // Truncate to 1000 characters
  if (working.length > 1000) {
    working = working.slice(0, 1000);
  }

  // If after stripping nothing meaningful remains
  if (working.length === 0) {
    return { clean: '', blocked: true, triggerType: 'injection' };
  }

  return { clean: working, blocked: false };
}
