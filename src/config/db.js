const fs = require('fs');
const { Pool } = require('pg');
require('dotenv').config();

function parseConnectionUrl(connectionString) {
  if (!connectionString) return null;
  try {
    return new URL(connectionString);
  } catch (_) {
    return null;
  }
}

function isRenderHost(host) {
  const normalizedHost = (host || '').toString().trim().toLowerCase();
  return normalizedHost === 'render.com' || normalizedHost.endsWith('.render.com');
}

function isSupabaseHost(host) {
  const normalizedHost = (host || '').toString().trim().toLowerCase();
  return (
    normalizedHost === 'supabase.com' ||
    normalizedHost.endsWith('.supabase.com') ||
    normalizedHost.endsWith('.supabase.co') ||
    normalizedHost === 'pooler.supabase.com' ||
    normalizedHost.endsWith('.pooler.supabase.com')
  );
}

function isLocalHost(host) {
  const normalizedHost = (host || '').toString().trim().toLowerCase();
  return ['localhost', '127.0.0.1', '::1', 'db'].includes(normalizedHost);
}

function shouldForceSsl(connectionString) {
  const rawSsl = (process.env.DB_SSL || '').toString().trim().toLowerCase();
  const parsedUrl = parseConnectionUrl(connectionString);
  const databaseHost = (process.env.DB_HOST || '').toString().trim().toLowerCase();
  const connectionHost = (parsedUrl?.hostname || '').toLowerCase();
  const sslMode = (parsedUrl?.searchParams.get('sslmode') || '').toLowerCase();
  const sslModes = ['allow', 'prefer', 'require', 'verify-ca', 'verify-full', 'no-verify'];

  if (sslMode === 'disable') {
    return false;
  }

  if (
    isRenderHost(databaseHost) ||
    isRenderHost(connectionHost) ||
    isSupabaseHost(databaseHost) ||
    isSupabaseHost(connectionHost) ||
    ['require', 'verify-ca', 'verify-full', 'no-verify'].includes(sslMode)
  ) {
    return true;
  }

  if (rawSsl === 'false' || rawSsl === '0' || rawSsl === 'disable') {
    return false;
  }

  if (['true', '1', 'require'].includes(rawSsl)) {
    return true;
  }

  if (isLocalHost(connectionHost || databaseHost)) return false;

  return process.env.NODE_ENV === 'production' || sslModes.includes(sslMode);
}

function removeConnectionStringSslOptions(connectionString) {
  const parsedUrl = new URL(connectionString);
  for (const option of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert']) {
    parsedUrl.searchParams.delete(option);
  }
  return parsedUrl.toString();
}

function loadOptionalCaCert() {
  const caPath = (process.env.DB_SSL_CA_PATH || '').toString().trim();
  if (!caPath) return undefined;
  try {
    return fs.readFileSync(caPath, 'utf8');
  } catch (err) {
    console.warn('[PostgreSQL] No se pudo leer DB_SSL_CA_PATH:', err.message);
    return undefined;
  }
}

function resolveSslConfig(connectionString) {
  const rawSsl = (process.env.DB_SSL || '').toString().trim().toLowerCase();
  const rawRejectUnauth = (process.env.DB_SSL_REJECT_UNAUTHORIZED || '').toString().trim().toLowerCase();
  const ca = loadOptionalCaCert();

  const rejectUnauthorized =
    rawRejectUnauth === 'true' || rawRejectUnauth === '1'
      ? true
      : rawRejectUnauth === 'false' || rawRejectUnauth === '0'
        ? false
        : Boolean(ca);

  if (shouldForceSsl(connectionString) || rawSsl === 'true' || rawSsl === '1' || rawSsl === 'require') {
    return {
      rejectUnauthorized,
      ...(ca ? { ca } : {}),
    };
  }

  if (rawSsl === 'false' || rawSsl === '0' || rawSsl === 'disable') {
    return false;
  }

  const parsedUrl = parseConnectionUrl(connectionString);
  if (connectionString && !parsedUrl) {
    return { rejectUnauthorized, ...(ca ? { ca } : {}) };
  }

  const host = (parsedUrl?.hostname || '').toLowerCase();
  if (host && !isLocalHost(host)) {
    return { rejectUnauthorized, ...(ca ? { ca } : {}) };
  }

  return false;
}

function buildPoolConfig() {
  const connectionString = (process.env.DATABASE_URL || '').toString().trim();
  const baseConfig = {
    max: Number(process.env.DB_POOL_MAX || 5),
    idleTimeoutMillis: Number(process.env.DB_IDLE_TIMEOUT_MS || 30000),
    connectionTimeoutMillis: Number(process.env.DB_CONNECT_TIMEOUT_MS || 8000),
  };

  if (connectionString) {
    const forceSsl = shouldForceSsl(connectionString);
    const ssl = resolveSslConfig(connectionString);
    return {
      ...baseConfig,
      connectionString: forceSsl
        ? removeConnectionStringSslOptions(connectionString)
        : connectionString,
      ...(ssl ? { ssl } : {}),
    };
  }

  const ssl = resolveSslConfig('');
  return {
    ...baseConfig,
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME || 'postgres',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || '',
    ...(ssl ? { ssl } : {}),
  };
}

const pool = new Pool(buildPoolConfig());

pool.on('error', (err) => {
  console.error('[PostgreSQL] Error inesperado en pool:', err.message);
});

async function query(text, params) {
  return pool.query(text, params);
}

async function testConnection() {
  const result = await pool.query('SELECT current_database() AS db, NOW() AS now');
  return result.rows[0];
}

module.exports = {
  pool,
  query,
  testConnection,
  buildPoolConfig,
  resolveSslConfig,
};