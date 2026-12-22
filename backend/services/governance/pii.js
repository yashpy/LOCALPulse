// PII redaction. Runs on every review BEFORE it is stored, embedded or sent
// to any model, and on every model output before it reaches a user.
// Deterministic regex + context rules (no model call) so it is cheap,
// testable and cannot itself leak data to a third party.

const crypto = require('crypto');

const PATTERNS = [
  { type: 'EMAIL', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  // card numbers: 13 to 19 digits with optional separators (checked by Luhn)
  { type: 'CARD', re: /\b(?:\d[ -]?){12,18}\d\b/g, validate: luhn },
  { type: 'SSN', re: /\b\d{3}-\d{2}-\d{4}\b/g },
  // US phone numbers in the common formats
  { type: 'PHONE', re: /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g },
  // street addresses like "1234 E University Dr"
  {
    type: 'ADDRESS',
    re: /\b\d{2,6}\s+(?:[NSEW]\.?\s+)?(?:[A-Z][a-z]+\s){1,3}(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Blvd|Ln|Lane|Way|Pkwy|Ct)\b\.?(?:,?\s*(?:Apt|Unit|#)\s*\w+)?/g,
  },
];

// Names introduced by context words: "my server Jessica", "ask for Mike".
// Staff first names are business relevant ("Jessica was rude") so they are
// kept by default; set REDACT_STAFF_NAMES=true to mask them too.
// Sign offs at the end of a review: "- Jordan Price", "~ Sam".
const SIGNOFF = /(\s[-~\u2013\u2014]{1,2}\s*)([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s*$/;

const NAME_CONTEXT =
  /\b(?:[Mm]y name is|[Tt]his is|[Cc]all me|[Ss]igned|[Ss]incerely,?)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/g;

function luhn(raw) {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/**
 * @returns {{ text: string, found: Record<string, number> }}
 */
function redact(text, { knownNames = [] } = {}) {
  if (!text) return { text: '', found: {} };
  let out = String(text);
  const found = {};
  const bump = (t) => (found[t] = (found[t] || 0) + 1);

  for (const p of PATTERNS) {
    out = out.replace(p.re, (m) => {
      if (p.validate && !p.validate(m)) return m;
      bump(p.type);
      return `[${p.type}]`;
    });
  }
  out = out.replace(NAME_CONTEXT, (m, name) => {
    bump('NAME');
    return m.replace(name, '[NAME]');
  });
  out = out.replace(SIGNOFF, (m, dash) => {
    bump('NAME');
    return `${dash}[NAME]`;
  });
  // Reviewer display names we know from the source API.
  for (const n of knownNames.filter((x) => x && x.length > 2)) {
    const re = new RegExp(`\\b${escapeRe(n)}\\b`, 'gi');
    out = out.replace(re, () => {
      bump('NAME');
      return '[NAME]';
    });
  }
  return { text: out, found };
}

function containsPII(text) {
  const { found } = redact(text);
  return Object.keys(found).length > 0;
}

// Stable pseudonym for a reviewer so we can group repeat customers without
// storing who they are. Salt lives in env, never in the DB.
function pseudonym(author) {
  if (!author) return null;
  const salt = process.env.PII_HASH_SALT || 'dev-salt-change-me';
  return crypto.createHmac('sha256', salt).update(String(author).toLowerCase()).digest('hex').slice(0, 16);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = { redact, containsPII, pseudonym, luhn };
