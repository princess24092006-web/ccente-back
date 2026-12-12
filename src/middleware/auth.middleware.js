const jwt = require('jsonwebtoken');
const { normalizeRole, ROLES } = require('../utils/roles');

function resolveJwtSecret() {
  const envSecret = (process.env.JWT_SECRET || '').toString().trim();
  if (envSecret) return envSecret;

  if (process.env.NODE_ENV === 'production') {
    throw new Error('Configuración inválida: JWT_SECRET es obligatorio en producción.');
  }
  console.warn('[Auth] JWT_SECRET no definido; usando clave efímera solo para desarrollo/pruebas locales.');
  return 'dev_only_local_jwt_secret_change_in_prod';
}

const JWT_SECRET = resolveJwtSecret();

function signToken(user) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      rol: normalizeRole(user.rol || ROLES.CLIENTE),
      sede_id: user.sede_id || null,
      nombre: user.nombre,
    },
    JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

function verifyAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token de autenticación requerido.' });
  }

  const token = authHeader.slice(7).trim();
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = {
      ...decoded,
      rol: normalizeRole(decoded.rol || ROLES.CLIENTE),
    };
    return next();
  } catch (_err) {
    return res.status(401).json({ error: 'Token inválido o expirado.' });
  }
}

function optionalAuth(req, _res, next) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    try {
      const decoded = jwt.verify(authHeader.slice(7).trim(), JWT_SECRET);
      req.user = {
        ...decoded,
        rol: normalizeRole(decoded.rol || ROLES.CLIENTE),
      };
    } catch (_err) {
      req.user = null;
    }
  }
  return next();
}

function requireRole(...roles) {
  const allowed = roles.map((r) => normalizeRole(r));
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'No autenticado.' });
    }
    const userRole = normalizeRole(req.user.rol);
    if (!allowed.includes(userRole)) {
      return res.status(403).json({
        error: `Acceso denegado. Se requiere rol: ${allowed.join(' o ')}.`,
      });
    }
    return next();
  };
}

module.exports = {
  signToken,
  verifyAuth,
  optionalAuth,
  requireRole,
};
