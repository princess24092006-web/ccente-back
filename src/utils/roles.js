const ROLES = Object.freeze({
  ADMIN: 'ADMIN',
  ASISTENTE: 'ASISTENTE',
  ESTILISTA: 'ESTILISTA',
  CLIENTE: 'CLIENTE',
});

const VALID_ROLES = Object.freeze([
  ROLES.ADMIN,
  ROLES.ASISTENTE,
  ROLES.ESTILISTA,
  ROLES.CLIENTE,
]);

/**
 * Normaliza variantes de rol (ADMINISTRADOR / ADMINISTRADORA -> ADMIN).
 */
function normalizeRole(rol) {
  const upper = (rol || ROLES.CLIENTE).toString().trim().toUpperCase();
  if (upper === 'ADMINISTRADOR' || upper === 'ADMINISTRADORA') {
    return ROLES.ADMIN;
  }
  if (upper === 'CLIENTA') {
    return ROLES.CLIENTE;
  }
  return upper;
}

function isAdminRole(rol) {
  return normalizeRole(rol) === ROLES.ADMIN;
}

function isStaffManagerRole(rol) {
  const normalized = normalizeRole(rol);
  return normalized === ROLES.ADMIN || normalized === ROLES.ASISTENTE;
}

function isValidRole(rol) {
  return VALID_ROLES.includes(normalizeRole(rol));
}

module.exports = {
  ROLES,
  VALID_ROLES,
  normalizeRole,
  isAdminRole,
  isStaffManagerRole,
  isValidRole,
};
