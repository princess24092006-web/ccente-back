const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../../config/db');
const { verifyAuth } = require('../../middleware/auth.middleware');
const { normalizeRole, ROLES } = require('../../utils/roles');
const { hasColumn } = require('../../utils/dbHelpers');
const { assertPasswordMeetsStandards } = require('../../utils/passwordStrength');
const {
  AVATARS_DIR,
  ALLOWED_MIME_TYPES,
  ALLOWED_EXTS,
  uploadAvatarMiddleware,
  safeRemoveFile,
  safeRemoveOldLocalAvatar,
} = require('./avatarUpload');

const router = express.Router();

function sanitizeUser(row) {
  const nombreCompleto = (row.nombre_completo || '').toString().trim();
  return {
    id: row.id,
    nombre_completo: nombreCompleto,
    nombre: nombreCompleto,
    email: row.email || '',
    telefono: row.telefono || '',
    dni: row.dni || '',
    rol: normalizeRole(row.rol),
    sede_id: row.sede_id || null,
    sede_nombre: row.sede_nombre || null,
    avatar_url: row.avatar_url || null,
    google_id: row.google_id || null,
    fecha_registro: row.fecha_registro || null,
  };
}

function isMobileRequest(req) {
  const raw = (req.headers['x-client-platform'] || '').toString().trim().toLowerCase();
  return raw === 'mobile' || raw === 'apk' || raw === 'android' || raw === 'ios';
}

router.use(verifyAuth);

// GET /api/profile
router.get('/', async (req, res, next) => {
  try {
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
    if (usuario.rol === ROLES.ADMIN && isMobileRequest(req)) {
      return res.status(403).json({
        error: 'El perfil administrativo se gestiona desde la versión web.',
      });
    }
    return res.json({ usuario });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/profile (y /api/usuarios/perfil)
router.put('/', uploadAvatarMiddleware, async (req, res, next) => {
  try {
    const currentRes = await query(
      `SELECT u.*, u.rol::text AS rol, s.nombre AS sede_nombre
         FROM usuarios u
         LEFT JOIN sedes s ON s.id = u.sede_id
        WHERE u.id = $1
        LIMIT 1`,
      [req.user.id]
    );
    if (currentRes.rows.length === 0) {
      safeRemoveFile(req.file?.path);
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    const current = currentRes.rows[0];
    const currentRole = normalizeRole(current.rol);
    if (currentRole === ROLES.ADMIN && isMobileRequest(req)) {
      safeRemoveFile(req.file?.path);
      return res.status(403).json({
        error: 'El perfil administrativo se gestiona desde la versión web.',
      });
    }

    const nombreInput = req.body.nombre_completo ?? req.body.nombre;
    const nombreCompleto = nombreInput !== undefined
      ? nombreInput.toString().trim()
      : (current.nombre_completo || '').toString().trim();

    if (!nombreCompleto || nombreCompleto.length < 2) {
      safeRemoveFile(req.file?.path);
      return res.status(400).json({
        error: 'El nombre completo es obligatorio (mínimo 2 caracteres).',
      });
    }

    const telefonoInput = req.body.telefono ?? req.body.celular;
    const telefono = telefonoInput !== undefined
      ? (telefonoInput.toString().trim() || '000000000')
      : (current.telefono || '000000000').toString().trim();

    if (telefono !== '000000000' && telefono.length < 6) {
      safeRemoveFile(req.file?.path);
      return res.status(400).json({
        error: 'Ingresa un número de teléfono válido (mínimo 6 dígitos).',
      });
    }

    const supportsDni = await hasColumn('usuarios', 'dni');
    if (!supportsDni) {
      await query('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS dni VARCHAR(12)');
    }
    const rawDniInput = req.body.dni;
    const cleanDni = rawDniInput !== undefined
      ? rawDniInput.toString().replace(/\D/g, '')
      : (current.dni || '').toString().replace(/\D/g, '');
    if (rawDniInput !== undefined) {
      if (!/^\d{8}$/.test(cleanDni) || /^0+$/.test(cleanDni)) {
        safeRemoveFile(req.file?.path);
        return res.status(400).json({ error: 'Ingresa un número de DNI válido (8 dígitos).' });
      }
      const dupDni = await query(
        'SELECT id FROM usuarios WHERE dni = $1 AND id <> $2 LIMIT 1',
        [cleanDni, req.user.id]
      );
      if (dupDni.rows.length > 0) {
        safeRemoveFile(req.file?.path);
        return res.status(409).json({ error: 'Este número de DNI ya está registrado por otro usuario.' });
      }
    }

    let sedeId = current.sede_id || null;
    if (currentRole === ROLES.CLIENTE && req.body.sede_id !== undefined) {
      const rawSede = req.body.sede_id?.toString().trim();
      if (!rawSede) {
        sedeId = null;
      } else {
        const parsedSede = Number(rawSede);
        if (!Number.isInteger(parsedSede) || parsedSede <= 0) {
          safeRemoveFile(req.file?.path);
          return res.status(400).json({ error: 'Sede inválida.' });
        }
        const sedeCheck = await query(
          'SELECT id FROM sedes WHERE id = $1 AND activo IS DISTINCT FROM FALSE LIMIT 1',
          [parsedSede]
        );
        if (sedeCheck.rows.length === 0) {
          safeRemoveFile(req.file?.path);
          return res.status(404).json({ error: 'La sede seleccionada no está disponible.' });
        }
        sedeId = parsedSede;
      }
    }

    const supportsAvatarUrl = await hasColumn('usuarios', 'avatar_url');
    const newAvatarUrl = req.file ? `/uploads/avatars/${req.file.filename}` : null;
    const quitarAvatar =
      req.body.quitar_avatar === true ||
      req.body.quitar_avatar === 'true' ||
      req.body.quitar_avatar === '1';

    if ((newAvatarUrl || quitarAvatar) && !supportsAvatarUrl) {
      await query('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS avatar_url TEXT');
    }

    if (newAvatarUrl) {
      await query(
        `UPDATE usuarios
            SET nombre_completo = $1,
                telefono = $2,
                dni = $3,
                sede_id = $4,
                avatar_url = $5
          WHERE id = $6`,
        [nombreCompleto, telefono, cleanDni || null, sedeId, newAvatarUrl, req.user.id]
      );
      safeRemoveOldLocalAvatar(current.avatar_url, newAvatarUrl);
    } else if (quitarAvatar) {
      await query(
        `UPDATE usuarios
            SET nombre_completo = $1,
                telefono = $2,
                dni = $3,
                sede_id = $4,
                avatar_url = NULL
          WHERE id = $5`,
        [nombreCompleto, telefono, cleanDni || null, sedeId, req.user.id]
      );
      safeRemoveOldLocalAvatar(current.avatar_url, null);
    } else {
      await query(
        `UPDATE usuarios
            SET nombre_completo = $1,
                telefono = $2,
                dni = $3,
                sede_id = $4
          WHERE id = $5`,
        [nombreCompleto, telefono, cleanDni || null, sedeId, req.user.id]
      );
    }

    const refreshed = await query(
      `SELECT u.*, u.rol::text AS rol, s.nombre AS sede_nombre
         FROM usuarios u
         LEFT JOIN sedes s ON s.id = u.sede_id
        WHERE u.id = $1
        LIMIT 1`,
      [req.user.id]
    );

    return res.json({
      message: 'Perfil actualizado correctamente.',
      usuario: sanitizeUser(refreshed.rows[0]),
    });
  } catch (err) {
    safeRemoveFile(req.file?.path);
    return next(err);
  }
});

router.AVATARS_DIR = AVATARS_DIR;
router.ALLOWED_MIME_TYPES = ALLOWED_MIME_TYPES;
router.ALLOWED_EXTS = ALLOWED_EXTS;

// PUT /api/profile/password (y /api/usuarios/perfil/password)
router.put('/password', async (req, res, next) => {
  try {
    const currentPassword = (req.body.current_password ?? req.body.password_actual ?? '').toString();
    const newPassword = (req.body.new_password ?? req.body.nueva_password ?? req.body.password ?? '').toString();
    const confirmPassword = req.body.confirm_password ?? req.body.confirmar_password;

    const currentRes = await query(
      `SELECT id, password_hash, rol::text AS rol, google_id
         FROM usuarios
        WHERE id = $1
        LIMIT 1`,
      [req.user.id]
    );
    if (currentRes.rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    const userRow = currentRes.rows[0];
    const currentRole = normalizeRole(userRow.rol);
    if (currentRole === ROLES.ADMIN && isMobileRequest(req)) {
      return res.status(403).json({
        error: 'El cambio de contraseña administrativo se gestiona desde la versión web.',
      });
    }

    if (confirmPassword !== undefined && confirmPassword.toString() !== newPassword) {
      return res.status(400).json({ error: 'La nueva contraseña y su confirmación no coinciden.' });
    }

    const storedHash = (userRow.password_hash || '').toString();
    const isGoogleWithoutManualAttempt = Boolean(userRow.google_id) && !currentPassword;
    if (!isGoogleWithoutManualAttempt) {
      if (!currentPassword) {
        return res.status(400).json({ error: 'Ingresa tu contraseña actual.' });
      }
      const matches = storedHash.startsWith('$2')
        ? await bcrypt.compare(currentPassword, storedHash)
        : currentPassword === storedHash;
      if (!matches) {
        return res.status(401).json({ error: 'La contraseña actual es incorrecta.' });
      }
    }

    const strength = assertPasswordMeetsStandards(newPassword);
    const sameAsOld = storedHash.startsWith('$2')
      ? await bcrypt.compare(newPassword, storedHash)
      : newPassword === storedHash;
    if (sameAsOld) {
      return res.status(400).json({ error: 'La nueva contraseña debe ser diferente a la actual.' });
    }

    const nextHash = await bcrypt.hash(newPassword, 10);
    await query('UPDATE usuarios SET password_hash = $1 WHERE id = $2', [nextHash, req.user.id]);

    return res.json({
      message: 'Contraseña actualizada correctamente.',
      strength: strength.label,
      level: strength.level,
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
