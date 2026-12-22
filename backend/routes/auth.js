const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { rateLimit } = require('express-rate-limit');
const { OAuth2Client } = require('google-auth-library');
const { query, serviceQuery } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

// Brute force protection on credential endpoints.
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false });

function signToken(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

// POST /api/auth/login
router.post('/login', loginLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'email and password required' });
  }

  const { rows } = await query('SELECT * FROM users WHERE email = $1', [
    email.toLowerCase().trim(),
  ]);
  const user = rows[0];
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });

  // Google only accounts have no password hash.
  const ok = user.password_hash ? await bcrypt.compare(password, user.password_hash) : false;
  if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

  res.json({
    token: signToken(user),
    user: { id: user.id, email: user.email, role: user.role },
  });
});

// GET /api/auth/me
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// POST /api/auth/owners  (admin only — creates an owner account directly,
// simplified stand-in for the invite-email flow described in the README)
router.post('/owners', requireAuth, requireAdmin, async (req, res) => {
  const { email, password, businessName, address } = req.body || {};
  if (!email || !password || !businessName) {
    return res
      .status(400)
      .json({ error: 'email, password, businessName required' });
  }

  const existing = await query('SELECT id FROM users WHERE email = $1', [
    email.toLowerCase().trim(),
  ]);
  if (existing.rows.length) {
    return res.status(409).json({ error: 'Email already registered' });
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const { rows: userRows } = await query(
    `INSERT INTO users (email, password_hash, role)
     VALUES ($1, $2, 'owner') RETURNING id, email, role`,
    [email.toLowerCase().trim(), passwordHash]
  );
  const owner = userRows[0];

  // businesses has FORCE ROW LEVEL SECURITY, so this insert needs a session
  // context; the caller is a verified admin (requireAdmin above).
  const { rows: bizRows } = await serviceQuery(
    `INSERT INTO businesses (owner_id, name, address)
     VALUES ($1, $2, $3) RETURNING *`,
    [owner.id, businessName, address || null]
  );

  res.status(201).json({ owner, business: bizRows[0] });
});

// ---------- Sign in with Google (OAuth 2.0 / OpenID Connect) ----------
// Frontend uses Google Identity Services to get an ID token (JWT signed by
// Google). We verify signature, audience (our client id), issuer, expiry
// and email_verified, then map to an EXISTING LOCALPulse user by email.
// Closed beta: Google sign in never creates accounts on its own; new
// businesses come in through the early access form + admin approval.
const googleClient = new OAuth2Client();

router.get('/google/config', (req, res) => {
  res.json({ clientId: process.env.GOOGLE_CLIENT_ID || null });
});

router.post('/google', loginLimiter, async (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) return res.status(501).json({ error: 'Google sign in not configured' });
  const credential = req.body?.credential;
  if (!credential) return res.status(400).json({ error: 'credential required' });

  let payload;
  try {
    const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: clientId });
    payload = ticket.getPayload();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid Google credential' });
  }
  if (!payload?.email || !payload.email_verified) {
    return res.status(401).json({ error: 'Google email not verified' });
  }
  const allowedDomain = process.env.GOOGLE_ALLOWED_HD;
  if (allowedDomain && payload.hd !== allowedDomain) {
    return res.status(403).json({ error: 'Account domain not allowed' });
  }

  const email = payload.email.toLowerCase();
  const { rows } = await query('SELECT * FROM users WHERE google_sub = $1 OR email = $2 ORDER BY (google_sub = $1) DESC LIMIT 1', [payload.sub, email]);
  const user = rows[0];
  if (!user) {
    return res.status(403).json({ error: 'No LOCALPulse account for this Google email yet. Request early access on the home page.' });
  }
  if (user.google_sub && user.google_sub !== payload.sub) {
    return res.status(401).json({ error: 'Google account mismatch' });
  }
  await query('UPDATE users SET google_sub = $1, last_login_at = now() WHERE id = $2', [payload.sub, user.id]);
  res.json({ token: signToken(user), user: { id: user.id, email: user.email, role: user.role } });
});

module.exports = router;
