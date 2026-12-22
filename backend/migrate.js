// Applies db/schema.sql then db/migrations/*.sql in order, once each.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { pool } = require('./db');

async function main() {
  // The least privilege app role cannot run DDL; only create the tracking
  // table when it is missing (migrations themselves run as the DB owner).
  const exists = await pool.query(`SELECT to_regclass('schema_migrations') IS NOT NULL AS ok`);
  if (!exists.rows[0].ok) {
    await pool.query(`CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  }
  const files = [path.join(__dirname, 'db', 'schema.sql')].concat(
    fs.readdirSync(path.join(__dirname, 'db', 'migrations')).filter((f) => f.endsWith('.sql')).sort().map((f) => path.join(__dirname, 'db', 'migrations', f))
  );
  for (const f of files) {
    const name = path.basename(f);
    const done = await pool.query('SELECT 1 FROM schema_migrations WHERE name = $1', [name]);
    if (done.rows.length) continue;
    let sql = fs.readFileSync(f, 'utf8');
    // 001 uses CREATE POLICY without IF NOT EXISTS: skip policies that exist.
    if (name === 'schema.sql') sql = sql.replace(/CREATE POLICY (\w+) ON (\w+)/g, 'DROP POLICY IF EXISTS $1 ON $2;\nCREATE POLICY $1 ON $2');
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    console.log(`applied ${name}`);
  }
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
