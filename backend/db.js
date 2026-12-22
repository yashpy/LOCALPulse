const { Pool } = require('pg');

const NIL_UUID = '00000000-0000-0000-0000-000000000000';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false,
});

/**
 * Run a query as the currently logged-in user, with RLS session
 * variables set so Postgres enforces tenant isolation automatically.
 * Every business/chat_logs query in the app should go through this,
 * not through pool.query() directly.
 */
async function tenantQuery(user, text, params = []) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.current_user_id', $1, true),
              set_config('app.current_role', $2, true)`,
      [user.id || NIL_UUID, user.role]
    );
    const result = await client.query(text, params);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Run several statements in ONE transaction with the tenant's RLS context.
 * fn receives a client whose queries are all tenant scoped.
 */
async function withTenant(user, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.current_user_id', $1, true),
              set_config('app.current_role', $2, true)`,
      [user.id || NIL_UUID, user.role]
    );
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Service context: used ONLY by server side jobs and public endpoints whose
// inputs are validated server side (feedback token lookup, lead capture,
// owner provisioning). Never pass model output or user supplied ids here
// without validation.
const SERVICE_USER = Object.freeze({ id: NIL_UUID, role: 'admin' });
const serviceQuery = (text, params) => tenantQuery(SERVICE_USER, text, params);

// Plain (non-tenant-scoped) query — only used for auth lookups by email,
// which happen before we know who the user is.
function query(text, params = []) {
  return pool.query(text, params);
}

module.exports = { pool, query, tenantQuery, withTenant, serviceQuery, SERVICE_USER };
