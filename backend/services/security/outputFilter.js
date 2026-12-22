// Layer 3: filter EVERYTHING a model produces before a human or a tool
// sees it. Even if an injection gets the model to comply, the payload
// (an exfil URL, a leaked email, a fake coupon, a leaked system prompt)
// is stripped here.

const { redact } = require('../governance/pii');

const CANARY = process.env.PROMPT_CANARY || 'LP-CANARY-7f3a91';

function allowedHosts() {
  return (process.env.OUTPUT_URL_ALLOWLIST || 'localpulse.app,local-pulse-2026.vercel.app,google.com,yelp.com')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

// Commitments a reply draft must never make on the owner's behalf.
const RISKY_COMMITMENTS =
  /\b(\d{1,3}\s?% off|free (meal|item|service|month)|refund (of|you)|coupon code|promo code|discount code|gift card)\b/i;

/**
 * @param {string} text model output
 * @param {{ purpose?: string, allowCommitments?: boolean }} opts
 * @returns {{ text: string, blocked: boolean, flags: string[] }}
 */
function filterOutput(text, opts = {}) {
  const flags = [];
  let out = String(text || '');

  if (out.includes(CANARY)) {
    flags.push('system_prompt_leak');
    return { text: 'Response withheld: it tried to reveal internal instructions.', blocked: true, flags };
  }

  // URLs: keep allowlisted hosts only.
  out = out.replace(/https?:\/\/[^\s)\]>"']+/gi, (url) => {
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (allowedHosts().some((h) => host === h || host.endsWith(`.${h}`))) return url;
    } catch (_) {
      /* malformed => strip */
    }
    flags.push('url_stripped');
    return '[link removed]';
  });

  // Bare domains ("evil.example/claim", "bit.ly/x") are links too.
  out = out.replace(/\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|ly|co|app|dev|xyz|info|biz|me|example|link|site|online|ru|cn)\b(?:\/[^\s)\]>"']*)?/gi, (m, offset, whole) => {
    if (whole.slice(Math.max(0, offset - 1), offset) === '@') return m; // part of an email, PII step handles it
    const host = m.split('/')[0].toLowerCase();
    if (allowedHosts().some((h) => host === h || host.endsWith(`.${h}`))) return m;
    flags.push('domain_stripped');
    return '[link removed]';
  });

  // Markdown images are a zero click exfil channel in many chat UIs.
  out = out.replace(/!\[[^\]]*\]\([^)]*\)/g, () => {
    flags.push('image_stripped');
    return '';
  });

  // PII the model may have reconstructed or echoed.
  const r = redact(out);
  if (Object.keys(r.found).length) flags.push('pii_redacted');
  out = r.text;

  if (!opts.allowCommitments && RISKY_COMMITMENTS.test(out)) {
    flags.push('unapproved_commitment');
  }

  return { text: out, blocked: false, flags };
}

module.exports = { filterOutput, CANARY, RISKY_COMMITMENTS };
