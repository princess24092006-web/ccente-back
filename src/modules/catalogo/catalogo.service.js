const { query } = require('../../config/db');
const { hasColumn, hasTable } = require('../../utils/dbHelpers');
const { getLimaTodayIso } = require('../../utils/time');
const ecommerceService = require('../ecommerce/ecommerce.service');

const HAIR_EXCLUSION_REGEX = '(facial|uñ|una|manicur|pedicur|masaje corporal|depila)';

async function listSedes() {
  const { rows } = await query(
    `SELECT id, nombre, direccion, telefono, activo
       FROM sedes
      WHERE activo IS DISTINCT FROM FALSE
      ORDER BY id ASC`
  );
  return rows;
}

async function listServicios({ sedeId = null, categoria = null, incluirInactivos = false } = {}) {
  const hasServicioSede = await hasTable('servicio_sede');
  const conditions = [
    `NOT (LOWER(COALESCE(srv.categoria, '')) ~ '${HAIR_EXCLUSION_REGEX}' OR LOWER(COALESCE(srv.nombre, '')) ~ '${HAIR_EXCLUSION_REGEX}')`,
  ];
  const params = [];

  if (!incluirInactivos) {
    conditions.push('srv.estado IS DISTINCT FROM FALSE');
  }
  if (categoria && categoria !== 'Todas') {
    params.push(categoria.trim());
    conditions.push(`LOWER(srv.categoria) = LOWER($${params.length})`);
  }

  if (hasServicioSede && sedeId) {
    params.push(Number(sedeId));
    const sedeParam = `$${params.length}`;
    if (!incluirInactivos) {
      conditions.push('COALESCE(ss.activo, TRUE) = TRUE');
    }
    const { rows } = await query(
      `SELECT srv.id,
              srv.nombre,
              srv.categoria,
              COALESCE(srv.descripcion, '') AS descripcion,
              COALESCE(ss.precio_override, srv.precio_base)::float AS precio_base,
              COALESCE(ss.precio_override, srv.precio_base)::float AS precio,
              COALESCE(ss.duracion_override_min, srv.duracion_base_min)::int AS duracion_base_min,
              srv.tipo_cabello_compatible,
              srv.nivel_danio_minimo,
              srv.imagen_url,
              (COALESCE(srv.estado, TRUE) AND COALESCE(ss.activo, TRUE)) AS activo,
              (COALESCE(srv.estado, TRUE) AND COALESCE(ss.activo, TRUE)) AS estado,
              ${sedeParam}::int AS sede_id
         FROM servicios srv
         LEFT JOIN servicio_sede ss
           ON ss.servicio_id = srv.id AND ss.sede_id = ${sedeParam}
        WHERE ${conditions.join(' AND ')}
        ORDER BY srv.categoria ASC, srv.id ASC`,
      params
    );
    return rows;
  }

  const { rows } = await query(
    `SELECT srv.id,
            srv.nombre,
            srv.categoria,
            COALESCE(srv.descripcion, '') AS descripcion,
            srv.precio_base::float AS precio_base,
            srv.precio_base::float AS precio,
            srv.duracion_base_min::int AS duracion_base_min,
            srv.tipo_cabello_compatible,
            srv.nivel_danio_minimo,
            srv.imagen_url,
            COALESCE(srv.estado, TRUE) AS activo,
            COALESCE(srv.estado, TRUE) AS estado
       FROM servicios srv
      WHERE ${conditions.join(' AND ')}
      ORDER BY srv.categoria ASC, srv.id ASC`,
    params
  );
  return rows;
}

async function listPromociones({ sedeId = null, sedeNombre = null, incluirInactivas = false } = {}) {
  const hasPromoServicio = await hasColumn('promociones', 'servicio_id');
  const todayLima = getLimaTodayIso();
  const conditions = [];
  const params = [];

  if (!incluirInactivas) {
    params.push(todayLima);
    const dateParam = `$${params.length}`;
    conditions.push("p.estado::text = 'ACTIVA'");
    conditions.push(`(p.fecha_inicio IS NULL OR p.fecha_inicio <= ${dateParam}::date)`);
    conditions.push(`(p.fecha_fin IS NULL OR p.fecha_fin >= ${dateParam}::date)`);
  }

  if (sedeId) {
    params.push(Number(sedeId));
    conditions.push(`(p.sede_id = $${params.length} OR p.sede_id IS NULL)`);
  } else if (sedeNombre) {
    params.push(sedeNombre.trim());
    conditions.push(`(LOWER(s.nombre) = LOWER($${params.length}) OR p.sede_id IS NULL)`);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const servicioCols = hasPromoServicio
    ? 'p.servicio_id, srv.nombre AS servicio_nombre,'
    : 'NULL::int AS servicio_id, NULL::text AS servicio_nombre,';
  const servicioJoin = hasPromoServicio
    ? 'LEFT JOIN servicios srv ON srv.id = p.servicio_id'
    : '';

  const { rows } = await query(
    `SELECT p.id,
            p.titulo,
            p.descripcion,
            p.precio_oferta::float AS precio_oferta,
            p.precio_oferta::float AS precio_promocional,
            p.sede_id,
            COALESCE(s.nombre, 'Todas las sedes') AS sede_nombre,
            ${servicioCols}
            TO_CHAR(p.fecha_inicio, 'YYYY-MM-DD') AS fecha_inicio,
            TO_CHAR(p.fecha_fin, 'YYYY-MM-DD') AS fecha_fin,
            p.imagen_url,
            p.estado::text AS estado,
            (p.estado::text = 'ACTIVA') AS activo
       FROM promociones p
       LEFT JOIN sedes s ON s.id = p.sede_id
       ${servicioJoin}
       ${whereClause}
      ORDER BY p.id DESC`,
    params
  );
  return rows;
}

async function listEstilistas({ sedeId = null } = {}) {
  const supportsAvatarUrl = await hasColumn('usuarios', 'avatar_url');
  const avatarCol = supportsAvatarUrl ? 'u.avatar_url,' : 'NULL::text AS avatar_url,';
  const conditions = ["UPPER(TRIM(u.rol::text)) = 'ESTILISTA'"];
  const params = [];

  if (sedeId) {
    params.push(Number(sedeId));
    conditions.push(`(u.sede_id = $${params.length} OR u.sede_id IS NULL)`);
  }

  const { rows } = await query(
    `SELECT u.id,
            u.nombre_completo,
            u.nombre_completo AS nombre,
            u.email,
            u.telefono,
            u.sede_id,
            ${avatarCol}
            s.nombre AS sede_nombre
       FROM usuarios u
       LEFT JOIN sedes s ON s.id = u.sede_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY u.nombre_completo ASC`,
    params
  );
  return rows;
}

async function listProductos(opts) {
  return ecommerceService.listProductos(opts);
}

module.exports = {
  HAIR_EXCLUSION_REGEX,
  listSedes,
  listServicios,
  listPromociones,
  listEstilistas,
  listProductos,
};
