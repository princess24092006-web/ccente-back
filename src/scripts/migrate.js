const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const { pool, testConnection } = require('../config/db');
const { assertPasswordMeetsStandards } = require('../utils/passwordStrength');

async function waitForDatabase(maxAttempts = 6, delayMs = 2000) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await testConnection();
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        console.warn(`[Migrate] Esperando PostgreSQL (intento ${attempt}/${maxAttempts}): ${err.message}`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastErr;
}

async function ensureEstadoCitaEnumSeparately() {
  try {
    await pool.query("ALTER TYPE estado_cita ADD VALUE IF NOT EXISTS 'EN_PROCESO'");
  } catch (err) {
    // 42704 = el tipo aún no existe (se creará dentro de database_update.sql)
    if (err.code !== '42704') {
      throw err;
    }
  }
}

async function bootstrapInitialAdminIfConfigured() {
  const existing = await pool.query(
    "SELECT id, email FROM usuarios WHERE UPPER(rol::text) IN ('ADMIN', 'ADMINISTRADOR', 'ADMINISTRADORA') LIMIT 1"
  );
  if (existing.rows.length > 0) return;

  const email = (process.env.ADMIN_INIT_EMAIL || '').toString().trim().toLowerCase();
  const password = (process.env.ADMIN_INIT_PASSWORD || '').toString();
  const dni = (process.env.ADMIN_INIT_DNI || '').toString().replace(/\D/g, '');
  const nombre = (process.env.ADMIN_INIT_NOMBRE || 'Administradora Principal').toString().trim();
  const telefono = (process.env.ADMIN_INIT_TELEFONO || '952374069').toString().trim();

  if (!email && !password && !dni) {
    console.log(
      '[Migrate] Aviso: aún no hay cuenta ADMIN. Para crearla automáticamente, define ADMIN_INIT_EMAIL, ADMIN_INIT_PASSWORD y ADMIN_INIT_DNI antes de migrar.'
    );
    return;
  }

  if (!email.endsWith('@ccentesalon.com')) {
    throw new Error('ADMIN_INIT_EMAIL debe terminar en @ccentesalon.com.');
  }
  if (!/^\d{8}$/.test(dni) || /^0+$/.test(dni)) {
    throw new Error('ADMIN_INIT_DNI debe tener exactamente 8 dígitos válidos.');
  }
  assertPasswordMeetsStandards(password);

  const hash = await bcrypt.hash(password, 10);
  await pool.query(
    `INSERT INTO usuarios (nombre_completo, email, telefono, dni, password_hash, rol)
     VALUES ($1, $2, $3, $4, $5, 'ADMIN'::rol_usuario)
     ON CONFLICT (email) DO NOTHING`,
    [nombre, email, telefono, dni, hash]
  );
  console.log(`[Migrate] Cuenta ADMIN inicial verificada/creada: ${email}`);
}

async function runMigration() {
  const sqlPath = path.join(__dirname, '..', '..', 'database_update.sql');
  const rawSql = fs.readFileSync(sqlPath, 'utf8');
  // Evita error 25001 cuando ALTER TYPE corre junto a otras sentencias en multi-statement
  const sql = rawSql.replace(/^\s*ALTER TYPE estado_cita ADD VALUE IF NOT EXISTS 'EN_PROCESO';\s*$/gm, '');

  const info = await waitForDatabase();
  console.log(`[Migrate] Conectado a base de datos "${info.db}" (${info.now})`);

  await ensureEstadoCitaEnumSeparately();
  await pool.query(sql);
  await bootstrapInitialAdminIfConfigured();

  const summary = await pool.query(`
    SELECT
      (SELECT COUNT(*)::int FROM sedes WHERE activo IS DISTINCT FROM FALSE) AS sedes_activas,
      (SELECT COUNT(*)::int FROM servicios WHERE estado IS DISTINCT FROM FALSE) AS servicios_activos,
      (SELECT COUNT(*)::int FROM servicio_sede WHERE activo = TRUE) AS servicio_sede_activos,
      (SELECT COUNT(*)::int FROM usuarios) AS total_usuarios
  `);
  console.log('[Migrate] Migración idempotente aplicada correctamente:', summary.rows[0]);
}

runMigration()
  .catch((err) => {
    console.error('[Migrate] Error ejecutando migración:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
