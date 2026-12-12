const crypto = require('crypto');
const dns = require('node:dns').promises;
const express = require('express');
const bcrypt = require('bcryptjs');
const { OAuth2Client } = require('google-auth-library');
const { query } = require('../config/db');
const { signToken, verifyAuth } = require('../middleware/auth.middleware');
const { normalizeRole, ROLES } = require('../utils/roles');
const { hasColumn } = require('../utils/dbHelpers');
const { assertPasswordMeetsStandards } = require('../utils/passwordStrength');

const router = express.Router();

const GOOGLE_WEB_CLIENT_ID =
  process.env.GOOGLE_WEB_CLIENT_ID ||
  '398878764390-7m7ip792finecifqq25nep2gg7gkp61c.apps.googleusercontent.com';

const googleOAuthClient = new OAuth2Client(GOOGLE_WEB_CLIENT_ID);

async function verifyGoogleIdToken(idToken, verifier = googleOAuthClient) {
  const ticket = await verifier.verifyIdToken({
    idToken,
    audience: GOOGLE_WEB_CLIENT_ID,
  });
  const payload = ticket.getPayload();
  if (!payload) {
    throw new Error('Payload de Google vacío.');
  }
  const email = (payload.email || '').toString().trim().toLowerCase();
  if (!email || !email.includes('@')) {
    throw new Error('La cuenta Google no devolvió un correo válido.');
  }
  if (payload.email_verified === false) {
    throw new Error('Tu correo de Google no está verificado.');
  }
  const fullName = (
    payload.name ||
    [payload.given_name, payload.family_name].filter(Boolean).join(' ') ||
    email.split('@')[0]
  )
    .toString()
    .trim();

  return {
    email,
    nombreCompleto: fullName || 'Clienta Google',
    googleId: (payload.sub || '').toString().trim() || null,
    avatarUrl: (payload.picture || '').toString().trim() || null,
  };
}

function resolveClientPlatform(req) {
  const raw = (
    req.body?.client_platform ||
    req.headers['x-client-platform'] ||
    ''
  )
    .toString()
    .trim()
    .toLowerCase();
  if (raw === 'mobile' || raw === 'apk' || raw === 'android' || raw === 'ios') {
    return 'mobile';
  }
  return raw === 'web' ? 'web' : '';
}

function isAdminBlockedOnClientPlatform(rol, clientPlatform) {
  return normalizeRole(rol) === ROLES.ADMIN && clientPlatform === 'mobile';
}

function isGoogleAllowedForRole(rol) {
  return normalizeRole(rol) === ROLES.CLIENTE;
}

function normalizeDni(rawDni) {
  return (rawDni || '').toString().replace(/\D/g, '');
}

function isValidDni(rawDni) {
  const digits = normalizeDni(rawDni);
  if (!/^\d{8}$/.test(digits)) return false;
  if (/^0+$/.test(digits)) return false;
  return true;
}

function buildLoginIdentifierConditions(columns) {
  const availableColumns = new Set(columns);
  const emailConditions = ['email', 'correo']
    .filter((column) => availableColumns.has(column))
    .map((column) => `LOWER(BTRIM(COALESCE(u.${column}::text, ''))) = LOWER($1)`);
  const phoneConditions = ['telefono', 'celular']
    .filter((column) => availableColumns.has(column))
    .map((column) => `BTRIM(COALESCE(u.${column}::text, '')) = $1`);

  return [...emailConditions, ...phoneConditions];
}

async function verifyStoredPassword(password, user) {
  const storedPassword = (user.password_hash || user.password || '').toString();
  if (/^\$2[aby]\$/.test(storedPassword)) {
    return bcrypt.compare(password, storedPassword);
  }
  return password === storedPassword;
}

function sanitizeUser(row) {
  const nombreCompleto = (row.nombre_completo || '').toString().trim();
  return {
    id: row.id,
    nombre_completo: nombreCompleto,
    nombre: nombreCompleto,
    email: row.email || row.correo || '',
    telefono: row.telefono || row.celular || '',
    dni: row.dni || '',
    rol: normalizeRole(row.rol),
    sede_id: row.sede_id || null,
    sede_nombre: row.sede_nombre || null,
    avatar_url: row.avatar_url || null,
    google_id: row.google_id || null,
    fecha_registro: row.fecha_registro || null,
  };
}

// POST /api/auth/login (acepta correo o número de celular + DNI obligatorio)
router.post('/login', async (req, res, next) => {
  try {
    const identifier = (
      req.body.email ||
      req.body.correo ||
      req.body.identificador ||
      req.body.telefono ||
      ''
    )
      .toString()
      .trim();
    const password = (req.body.password || '').toString();
    const dni = normalizeDni(req.body.dni || '');
    const clientPlatform = resolveClientPlatform(req);

    if (!identifier || !password) {
      return res.status(400).json({ error: 'Ingresa tu correo o celular y tu contraseña.' });
    }
    if (!isValidDni(dni)) {
      return res.status(400).json({ error: 'Ingresa un número de DNI válido (8 dígitos) para iniciar sesión.' });
    }

    const loginColumns = ['email', 'correo', 'telefono', 'celular'];
    const detectedColumns = (
      await Promise.all(
        loginColumns.map(async (column) => ((await hasColumn('usuarios', column)) ? column : null))
      )
    ).filter(Boolean);
    const availableLoginColumns =
      detectedColumns.length > 0 ? detectedColumns : ['email', 'telefono'];
    const identifierConditions = buildLoginIdentifierConditions(availableLoginColumns);
    if (identifierConditions.length === 0) {
      throw new Error('La tabla usuarios no tiene una columna de correo o teléfono para iniciar sesión.');
    }

    const { rows } = await query(
      `SELECT u.*, u.rol::text AS rol, s.nombre AS sede_nombre
         FROM usuarios u
         LEFT JOIN sedes s ON s.id = u.sede_id
        WHERE ${identifierConditions.join('\n           OR ')}
        LIMIT 1`,
      [identifier]
    );

    if (rows.length === 0) {
      return res.status(401).json({ error: 'Credenciales inválidas.' });
    }

    let user = rows[0];
    const validPassword = await verifyStoredPassword(password, user);
    if (!validPassword) {
      return res.status(401).json({ error: 'Credenciales inválidas.' });
    }

    const supportsDni = await hasColumn('usuarios', 'dni');
    if (supportsDni) {
      const existingDni = normalizeDni(user.dni || '');
      if (isValidDni(existingDni)) {
        if (existingDni !== dni) {
          return res.status(401).json({ error: 'El número de DNI ingresado no coincide con esta cuenta.' });
        }
      } else {
        const dupDni = await query(
          'SELECT id FROM usuarios WHERE dni = $1 AND id <> $2 LIMIT 1',
          [dni, user.id]
        );
        if (dupDni.rows.length > 0) {
          return res.status(409).json({ error: 'Este número de DNI ya está asociado a otra cuenta.' });
        }
        await query('UPDATE usuarios SET dni = $1 WHERE id = $2', [dni, user.id]);
        user = { ...user, dni };
      }
    }

    const usuario = sanitizeUser(user);
    if (isAdminBlockedOnClientPlatform(usuario.rol, clientPlatform)) {
      return res.status(403).json({
        error: 'El dashboard administrativo se gestiona exclusivamente desde la versión web.',
      });
    }

    const token = signToken(usuario);
    return res.json({ token, usuario });
  } catch (err) {
    return next(err);
  }
});

function normalizePhoneDigits(rawPhone) {
  return (rawPhone || '').toString().replace(/\D/g, '');
}

function isValidClientPhone(rawPhone) {
  const digits = normalizePhoneDigits(rawPhone);
  if (digits.length < 9 || digits.length > 15) return false;
  if (/^0+$/.test(digits)) return false;
  return true;
}

async function resolveGoogleMxStatus(domain, resolveMxFn = dns.resolveMx) {
  const d = (domain || '').toLowerCase().trim();
  if (!d) return false;
  if (d === 'gmail.com' || d === 'googlemail.com') return true;
  try {
    const mx = await Promise.race([
      resolveMxFn(d),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1200)),
    ]);
    return Array.isArray(mx) && mx.some((r) => /google\.com|googlemail\.com/i.test(r.exchange || ''));
  } catch (_) {
    return null;
  }
}

// GET /api/auth/check-email?email=...
router.get('/check-email', async (req, res, next) => {
  try {
    const email = (req.query.email || '').toString().trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.json({
        valid_format: false,
        exists: false,
        registered_with_google: false,
        is_google_domain: false,
        has_google_mx: null,
        message: 'Ingresa un correo electrónico válido.',
      });
    }

    const domain = email.split('@')[1] || '';
    const isGoogleDomain = domain === 'gmail.com' || domain === 'googlemail.com';
    const supportsGoogleId = await hasColumn('usuarios', 'google_id');
    const googleSel = supportsGoogleId ? 'google_id' : 'NULL::text AS google_id';

    const { rows } = await query(
      `SELECT id, ${googleSel}, UPPER(rol::text) AS rol
         FROM usuarios
        WHERE LOWER(email) = LOWER($1)
        LIMIT 1`,
      [email]
    );

    const hasGoogleMx = await resolveGoogleMxStatus(domain);
    const exists = rows.length > 0;
    const registeredWithGoogle = exists && Boolean(rows[0].google_id);

    let message;
    if (registeredWithGoogle) {
      message = 'Este correo ya está registrado con Google. Inicia sesión con "Continuar con Google".';
    } else if (exists) {
      message = 'Este correo ya tiene una cuenta registrada en CCente.';
    } else if (isGoogleDomain || hasGoogleMx === true) {
      message = 'Correo compatible con Google y disponible para registro.';
    } else if (hasGoogleMx === false) {
      message = 'Correo disponible (no asociado a servidores de Google).';
    } else {
      message = 'Correo disponible para registro.';
    }

    return res.json({
      valid_format: true,
      exists,
      registered_with_google: registeredWithGoogle,
      is_google_domain: isGoogleDomain,
      has_google_mx: hasGoogleMx,
      message,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/register (Registro rápido exclusivo de clientas)
router.post('/register', async (req, res, next) => {
  try {
    const nombreCompleto = (
      req.body.nombre_completo ||
      `${req.body.nombre || ''} ${req.body.apellido || ''}`
    )
      .toString()
      .trim();
    const email = (req.body.email || req.body.correo || '').toString().trim().toLowerCase();
    const telefono = (req.body.telefono || req.body.celular || '').toString().trim();
    const dni = normalizeDni(req.body.dni || '');
    const password = (req.body.password || '').toString();
    const sedeId = req.body.sede_id ? Number(req.body.sede_id) : null;

    if (!nombreCompleto || !email || !password) {
      return res.status(400).json({ error: 'Nombre completo, correo y contraseña son obligatorios.' });
    }
    if (!isValidDni(dni)) {
      return res.status(400).json({
        error: 'Ingresa un número de DNI válido (8 dígitos) para registrarte.',
      });
    }
    if (!isValidClientPhone(telefono)) {
      return res.status(400).json({
        error: 'Ingresa un número de celular válido (mínimo 9 dígitos) para tus reservas y notificaciones.',
      });
    }
    try {
      assertPasswordMeetsStandards(password);
    } catch (pwErr) {
      return res.status(pwErr.status || 400).json({ error: pwErr.message });
    }

    const supportsGoogleId = await hasColumn('usuarios', 'google_id');
    const supportsDni = await hasColumn('usuarios', 'dni');
    if (!supportsDni) {
      await query('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS dni VARCHAR(12)');
    }

    const existing = await query(
      supportsGoogleId
        ? 'SELECT id, google_id FROM usuarios WHERE LOWER(email) = LOWER($1) LIMIT 1'
        : 'SELECT id, NULL::text AS google_id FROM usuarios WHERE LOWER(email) = LOWER($1) LIMIT 1',
      [email]
    );
    if (existing.rows.length > 0) {
      if (existing.rows[0].google_id) {
        return res.status(409).json({
          error: 'Este correo ya está registrado con Google. Usa el botón "Continuar con Google".',
          registered_with_google: true,
        });
      }
      return res.status(409).json({ error: 'Ya existe una cuenta registrada con este correo.' });
    }

    const dupDni = await query('SELECT id FROM usuarios WHERE dni = $1 LIMIT 1', [dni]);
    if (dupDni.rows.length > 0) {
      return res.status(409).json({ error: 'Ya existe una cuenta registrada con este número de DNI.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const { rows } = await query(
      `INSERT INTO usuarios (nombre_completo, email, telefono, dni, password_hash, rol, sede_id)
       VALUES ($1, $2, $3, $4, $5, 'CLIENTE'::rol_usuario, $6)
       RETURNING id, nombre_completo, email, telefono, dni, rol::text AS rol, sede_id, fecha_registro`,
      [nombreCompleto, email, telefono, dni, passwordHash, sedeId]
    );

    let sedeNombre = null;
    if (rows[0].sede_id) {
      const sedeRes = await query('SELECT nombre FROM sedes WHERE id = $1', [rows[0].sede_id]);
      sedeNombre = sedeRes.rows[0]?.nombre || null;
    }

    const usuario = sanitizeUser({ ...rows[0], sede_nombre: sedeNombre });
    const token = signToken(usuario);

    return res.status(201).json({ token, usuario });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/google (Verificación criptográfica de idToken EXCLUSIVO para CLIENTE)
router.post('/google', async (req, res, next) => {
  try {
    const idToken = (req.body.id_token || req.body.idToken || '').toString().trim();
    const telefono = (req.body.telefono || '000000000').toString().trim() || '000000000';
    const sedeId = req.body.sede_id ? Number(req.body.sede_id) : null;

    if (!idToken) {
      return res.status(400).json({
        error: 'Se requiere el idToken de Google para autenticar tu cuenta.',
      });
    }

    let verifiedGoogle;
    try {
      verifiedGoogle = await verifyGoogleIdToken(idToken);
    } catch (verifyErr) {
      return res.status(401).json({
        error: 'No se pudo verificar tu cuenta con Google. Intenta iniciar sesión nuevamente.',
      });
    }

    const { email, nombreCompleto, googleId, avatarUrl } = verifiedGoogle;
    const supportsGoogleId = await hasColumn('usuarios', 'google_id');
    const supportsAvatarUrl = await hasColumn('usuarios', 'avatar_url');

    const existing = supportsGoogleId && googleId
      ? await query(
        `SELECT u.*, u.rol::text AS rol, s.nombre AS sede_nombre
             FROM usuarios u
             LEFT JOIN sedes s ON s.id = u.sede_id
            WHERE u.google_id = $1 OR LOWER(u.email) = LOWER($2)
            LIMIT 1`,
        [googleId, email]
      )
      : await query(
        `SELECT u.*, u.rol::text AS rol, s.nombre AS sede_nombre
             FROM usuarios u
             LEFT JOIN sedes s ON s.id = u.sede_id
            WHERE LOWER(u.email) = LOWER($1)
            LIMIT 1`,
        [email]
      );

    let userRow;
    if (existing.rows.length > 0) {
      userRow = existing.rows[0];
      if (!isGoogleAllowedForRole(userRow.rol)) {
        return res.status(403).json({
          error:
            'El acceso con Google es exclusivo para cuentas de clienta. Estilistas, asistentes y administración deben iniciar sesión con sus credenciales.',
        });
      }

      const sets = [];
      const params = [];
      if (supportsGoogleId && googleId && userRow.google_id !== googleId) {
        params.push(googleId);
        sets.push(`google_id = $${params.length}`);
      }
      if (supportsAvatarUrl && avatarUrl && userRow.avatar_url !== avatarUrl) {
        params.push(avatarUrl);
        sets.push(`avatar_url = $${params.length}`);
      }
      if (nombreCompleto && (!userRow.nombre_completo || userRow.nombre_completo === 'Clienta Google')) {
        params.push(nombreCompleto);
        sets.push(`nombre_completo = $${params.length}`);
      }
      if (sets.length > 0) {
        params.push(userRow.id);
        await query(`UPDATE usuarios SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
        const refreshed = await query(
          `SELECT u.*, u.rol::text AS rol, s.nombre AS sede_nombre
             FROM usuarios u
             LEFT JOIN sedes s ON s.id = u.sede_id
            WHERE u.id = $1 LIMIT 1`,
          [userRow.id]
        );
        userRow = refreshed.rows[0];
      }
    } else {
      const randomSecret = crypto.randomBytes(24).toString('hex');
      const passwordHash = await bcrypt.hash(randomSecret, 10);

      const cols = ['nombre_completo', 'email', 'telefono', 'password_hash', 'rol', 'sede_id'];
      const vals = [nombreCompleto, email, telefono, passwordHash, ROLES.CLIENTE, sedeId];
      const placeholders = ['$1', '$2', '$3', '$4', '$5::rol_usuario', '$6'];

      if (supportsGoogleId && googleId) {
        cols.push('google_id');
        vals.push(googleId);
        placeholders.push(`$${vals.length}`);
      }
      if (supportsAvatarUrl && avatarUrl) {
        cols.push('avatar_url');
        vals.push(avatarUrl);
        placeholders.push(`$${vals.length}`);
      }

      const inserted = await query(
        `INSERT INTO usuarios (${cols.join(', ')})
         VALUES (${placeholders.join(', ')})
         RETURNING id`,
        vals
      );

      const created = await query(
        `SELECT u.*, u.rol::text AS rol, s.nombre AS sede_nombre
           FROM usuarios u
           LEFT JOIN sedes s ON s.id = u.sede_id
          WHERE u.id = $1 LIMIT 1`,
        [inserted.rows[0].id]
      );
      userRow = created.rows[0];
    }

    const usuario = {
      ...sanitizeUser(userRow),
      rol: ROLES.CLIENTE,
    };
    const token = signToken(usuario);
    const requiresPhone = !isValidClientPhone(usuario.telefono);
    const requiresDni = !isValidDni(usuario.dni);
    return res.json({
      token,
      usuario,
      requires_phone: requiresPhone,
      requires_dni: requiresDni,
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/auth/me
router.get('/me', verifyAuth, async (req, res, next) => {
  try {
    const clientPlatform = resolveClientPlatform(req);
    const { rows } = await query(
      `SELECT u.*, u.rol::text AS rol, s.nombre AS sede_nombre
         FROM usuarios u
         LEFT JOIN sedes s ON s.id = u.sede_id
        WHERE u.id = $1
        LIMIT 1`,
      [req.user.id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    const usuario = sanitizeUser(rows[0]);
    if (isAdminBlockedOnClientPlatform(usuario.rol, clientPlatform)) {
      return res.status(403).json({
        error: 'El dashboard administrativo se gestiona exclusivamente desde la versión web.',
      });
    }

    return res.json({ usuario });
  } catch (err) {
    return next(err);
  }
});

router.GOOGLE_WEB_CLIENT_ID = GOOGLE_WEB_CLIENT_ID;
router.verifyGoogleIdToken = verifyGoogleIdToken;
router.resolveClientPlatform = resolveClientPlatform;
router.isAdminBlockedOnClientPlatform = isAdminBlockedOnClientPlatform;
router.isGoogleAllowedForRole = isGoogleAllowedForRole;
router.isValidClientPhone = isValidClientPhone;
router.normalizeDni = normalizeDni;
router.isValidDni = isValidDni;
router.resolveGoogleMxStatus = resolveGoogleMxStatus;
router.buildLoginIdentifierConditions = buildLoginIdentifierConditions;
router.verifyStoredPassword = verifyStoredPassword;

module.exports = router;
