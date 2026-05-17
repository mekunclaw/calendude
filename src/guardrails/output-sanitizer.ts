/**
 * Layer 7: Output Sanitization
 *
 * Final safety net before sending a response to the user.
 * Strips PII, URLs, markdown artifacts, and enforces length limits.
 */

// ─── Patterns to Strip ───

// Email addresses
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

// URLs (http, https, ftp, bare domains with TLDs)
const URL_RE = /(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>"{}|\\^`[\]]+/gi;

// Markdown links: [text](url)
const MARKDOWN_LINK_RE = /\[([^\]]*)\]\([^)]*\)/g;

// Code blocks (any remaining fenced or indented)
const CODE_BLOCK_RE = /```[\s\S]*?```/g;
const INLINE_CODE_RE = /`[^`\n]+`/g;

// Raw angle-bracket tags (potential HTML)
const HTML_TAG_RE = /<\/?\s*[a-zA-Z][a-zA-Z0-9]*(?:\s+[^>]*)?>/g;

// Phone numbers (basic)
const PHONE_RE = /(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g;

// Generic fallback when content is fully stripped
const GENERIC_FALLBACK = "I can help you schedule time. Try: 'Are you free Tuesday at 3pm?'";

// ─── Sanitize ───

/**
 * Sanitize output text before sending to the user.
 * Strips emails, URLs, code blocks, and truncates to 500 chars.
 */
export function sanitizeOutput(text: string): string {
  if (typeof text !== 'string') return GENERIC_FALLBACK;

  let clean = text;

  // Strip emails
  clean = clean.replace(EMAIL_RE, '[email removed]');

  // Strip URLs
  clean = clean.replace(URL_RE, '[link removed]');

  // Strip markdown links (keep link text if present)
  clean = clean.replace(MARKDOWN_LINK_RE, (_match, text) => text || '[link removed]');

  // Strip code blocks
  clean = clean.replace(CODE_BLOCK_RE, '');
  clean = clean.replace(INLINE_CODE_RE, '');

  // Strip HTML tags
  clean = clean.replace(HTML_TAG_RE, '');

  // Strip phone numbers
  clean = clean.replace(PHONE_RE, '[phone removed]');

  // Clean up doubled spaces from removals
  clean = clean.replace(/\s{2,}/g, ' ').trim();

  // Enforce max 500 characters
  if (clean.length > 500) {
    clean = clean.slice(0, 497) + '...';
  }

  // If nothing meaningful remains, use fallback
  if (clean.length === 0 || clean === '...') {
    return GENERIC_FALLBACK;
  }

  return clean;
}
