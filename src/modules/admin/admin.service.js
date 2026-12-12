const bcrypt = require('bcryptjs');
const { pool, query } = require('../../config/db');
const { hasColumn, hasTable } = require('../../utils/dbHelpers');
const { normalizeRole, isValidRole } = require('../../utils/roles');
const { assertPasswordMeetsStandards } = require('../../utils/passwordStrength');
const { getLimaTodayIso, isValidIsoDate } = require('../../utils/time');
const {
  safeRemoveFile,
  safeRemoveOldLocalServicioImagen,
} = require('./servicioUpload');
const {
  safeRemoveOldLocalPromoImagen,
} = require('./promoUpload');
const {
  safeRemoveOldLocalAvatar,
} = require('../profile/avatarUpload');

const NON_HAIR_REGEX = /(facial|uñ|una|manicur|pedicur|masaje corporal|depila)/i;

function parseBoolFlag(value, fallback = true) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const str = value.toString().trim().toLowerCase();
  if (str === 'false' || str === '0' || str === 'no') return false;
  if (str === 'true' || str === '1' || str === 'si' || str === 'sí') return true;
  return fallback;
}

function parseSedesConfig(raw) {
  if (!raw) return null;
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? parsed : null;
    } catch (_err) {
      throw createHttpError(400, 'Formato inválido en sedes_config.');
    }
  }
  return null;
}

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function assertHairService({ nombre, categoria }) {
  if (NON_HAIR_REGEX.test(nombre || '') || NON_HAIR_REGEX.test(categoria || '')) {
    throw createHttpError(
      400,
      'Solo se permiten servicios capilares en CCente Salon Spa (sin masajes faciales ni uñas).'
    );
  }
}

async function getResumen({ fecha = null, sedeId = null } = {}) {
  const targetFecha = fecha && isValidIsoDate(fecha) ? fecha : getLimaTodayIso();
  const yesterdayFecha = addDaysIso(targetFecha, -1);
  const params = [targetFecha, yesterdayFecha];
  let sedeFilter = '';
  let fidelidadSedeFilter = '';
  if (sedeId) {
    params.push(Number(sedeId));
    sedeFilter = `AND sede_id = $${params.length}`;
    fidelidadSedeFilter = `AND sede_id = $2`;
  }

  const citasRes = await query(
    `SELECT
       COUNT(*) FILTER (WHERE fecha_cita = $1::date AND UPPER(estado::text) <> 'CANCELADA')::int AS total_activas,
       COUNT(*) FILTER (WHERE fecha_cita = $2::date AND UPPER(estado::text) <> 'CANCELADA')::int AS total_ayer,
       COUNT(*) FILTER (WHERE fecha_cita = $1::date AND estilista_id IS NULL AND UPPER(estado::text) <> 'CANCELADA')::int AS sin_asignar,
       COUNT(*) FILTER (WHERE fecha_cita = $1::date AND UPPER(COALESCE(origen, 'APP')) = 'PRESENCIAL' AND UPPER(estado::text) <> 'CANCELADA')::int AS walk_ins,
       COUNT(*) FILTER (WHERE fecha_cita = $1::date AND UPPER(estado::text) = 'PENDIENTE_WHATSAPP')::int AS pendientes_whatsapp,
       COUNT(*) FILTER (WHERE fecha_cita = $1::date AND UPPER(estado::text) = 'EN_PROCESO')::int AS en_proceso,
       COUNT(*) FILTER (WHERE fecha_cita = $1::date AND UPPER(estado::text) = 'COMPLETADA')::int AS completadas,
       COALESCE(SUM(monto_total) FILTER (WHERE fecha_cita = $1::date AND UPPER(estado::text) <> 'CANCELADA'), 0)::float AS ingresos_estimados
     FROM citas
     WHERE fecha_cita IN ($1::date, $2::date)
       ${sedeFilter}`,
    params
  );

  let fidelidadesMarcadas = 0;
  const hasFidelidad = await hasTable('fidelidad_movimientos');
  if (hasFidelidad) {
    const fidParams = [targetFecha];
    if (sedeId) fidParams.push(Number(sedeId));
    const fidRes = await query(
      `SELECT COUNT(*)::int AS total
         FROM fidelidad_movimientos
        WHERE tipo = 'MARCACION'
          AND (created_at AT TIME ZONE 'America/Lima')::date = $1::date
          ${fidelidadSedeFilter}`,
      fidParams
    );
    fidelidadesMarcadas = fidRes.rows[0]?.total || 0;
  }

  const porSedeRes = await query(
    `SELECT s.id AS sede_id,
            s.nombre AS sede_nombre,
            COALESCE(s.direccion, '') AS direccion,
            COUNT(c.id) FILTER (WHERE UPPER(c.estado::text) <> 'CANCELADA')::int AS total_activas,
            COUNT(c.id) FILTER (WHERE c.estilista_id IS NULL AND UPPER(c.estado::text) <> 'CANCELADA')::int AS sin_asignar,
            COALESCE(SUM(c.monto_total) FILTER (WHERE UPPER(c.estado::text) <> 'CANCELADA'), 0)::float AS ingresos_estimados,
            (SELECT COUNT(*)::int FROM usuarios u WHERE u.sede_id = s.id AND UPPER(u.rol::text) IN ('CLIENTE', 'CLIENTA')) AS clientas_count,
            (SELECT COUNT(*)::int FROM usuarios u WHERE u.sede_id = s.id AND UPPER(u.rol::text) = 'ESTILISTA') AS estilistas_count,
            (SELECT COUNT(*)::int FROM usuarios u WHERE u.sede_id = s.id AND UPPER(u.rol::text) = 'ASISTENTE') AS asistentes_count
       FROM sedes s
       LEFT JOIN citas c
         ON c.sede_id = s.id AND c.fecha_cita = $1::date
      WHERE s.activo IS DISTINCT FROM FALSE
      GROUP BY s.id, s.nombre, s.direccion
      ORDER BY s.id ASC`,
    [targetFecha]
  );

  const countsRes = await query(
    `SELECT
       (SELECT COUNT(*)::int FROM servicios WHERE estado IS DISTINCT FROM FALSE) AS servicios_activos,
       (SELECT COUNT(*)::int FROM promociones WHERE estado::text = 'ACTIVA') AS promociones_activas,
       (SELECT COUNT(*)::int FROM usuarios WHERE UPPER(rol::text) = 'ESTILISTA') AS estilistas_activas,
       (SELECT COUNT(*)::int FROM usuarios WHERE UPPER(rol::text) IN ('CLIENTE', 'CLIENTA')) AS total_clientas`
  );

  return {
    fecha: targetFecha,
    sede_id: sedeId ? Number(sedeId) : null,
    ...citasRes.rows[0],
    fidelidades_marcadas: fidelidadesMarcadas,
    ...countsRes.rows[0],
    por_sede: porSedeRes.rows,
  };
}

// ================= SEDES =================
async function listSedesAdmin() {
  const { rows } = await query(
    `SELECT id, nombre, COALESCE(direccion, '') AS direccion, COALESCE(telefono, '') AS telefono,
            COALESCE(activo, TRUE) AS activo
       FROM sedes
      ORDER BY id ASC`
  );
  return rows;
}

async function updateSede(id, payload) {
  const nombre = (payload.nombre || '').toString().trim();
  const direccion = (payload.direccion || '').toString().trim();
  const telefono = (payload.telefono || '').toString().trim();
  const activo = payload.activo !== false;

  if (!nombre || !direccion) {
    throw createHttpError(400, 'Nombre y dirección de la sede son obligatorios.');
  }

  const { rows } = await query(
    `UPDATE sedes
        SET nombre = $1, direccion = $2, telefono = $3, activo = $4
      WHERE id = $5
      RETURNING id, nombre, COALESCE(direccion, '') AS direccion,
                COALESCE(telefono, '') AS telefono, COALESCE(activo, TRUE) AS activo`,
    [nombre, direccion, telefono, activo, id]
  );
  if (rows.length === 0) {
    throw createHttpError(404, 'Sede no encontrada.');
  }
  return rows[0];
}

// ================= SERVICIOS CAPILARES POR SEDE =================
async function attachSedesConfigToServicios(serviciosRows) {
  if (serviciosRows.length === 0) return [];
  const sedesRes = await query(
    'SELECT id, nombre FROM sedes WHERE activo IS DISTINCT FROM FALSE ORDER BY id ASC'
  );
  const sedes = sedesRes.rows;
  const hasServicioSede = await hasTable('servicio_sede');

  let configByServicio = new Map();
  if (hasServicioSede) {
    const ssRes = await query(
      `SELECT servicio_id, sede_id, activo,
              precio_override::float AS precio_override,
              duracion_override_min::int AS duracion_override_min
         FROM servicio_sede`
    );
    for (const row of ssRes.rows) {
      if (!configByServicio.has(row.servicio_id)) {
        configByServicio.set(row.servicio_id, new Map());
      }
      configByServicio.get(row.servicio_id).set(row.sede_id, row);
    }
  }

  return serviciosRows.map((srv) => {
    const srvMap = configByServicio.get(srv.id) || new Map();
    const sedesConfig = sedes.map((s) => {
      const item = srvMap.get(s.id);
      return {
        sede_id: s.id,
        sede_nombre: s.nombre,
        activo: item ? item.activo !== false : srv.estado !== false,
        precio_override: item?.precio_override ?? null,
        duracion_override_min: item?.duracion_override_min ?? null,
      };
    });
    return {
      ...srv,
      sedes_config: sedesConfig,
    };
  });
}

async function listServiciosAdmin({ sedeId = null } = {}) {
  const { rows } = await query(
    `SELECT id,
            nombre,
            categoria,
            COALESCE(descripcion, '') AS descripcion,
            precio_base::float AS precio_base,
            precio_base::float AS precio,
            duracion_base_min::int AS duracion_base_min,
            tipo_cabello_compatible,
            nivel_danio_minimo,
            imagen_url,
            COALESCE(estado, TRUE) AS activo,
            COALESCE(estado, TRUE) AS estado
       FROM servicios
      ORDER BY id DESC`
  );
  const enriched = await attachSedesConfigToServicios(rows);
  if (!sedeId) return enriched;
  return enriched.filter((srv) =>
    srv.sedes_config.some((sc) => sc.sede_id === Number(sedeId) && sc.activo)
  );
}

async function syncServicioSedes(client, servicioId, sedesConfig, defaultActivo) {
  const hasServicioSede = await hasTable('servicio_sede', client);
  if (!hasServicioSede) return;

  if (Array.isArray(sedesConfig) && sedesConfig.length > 0) {
    for (const cfg of sedesConfig) {
      const sId = Number(cfg.sede_id);
      if (!sId) continue;
      const activo = cfg.activo !== false;
      const precioOverride =
        cfg.precio_override !== null && cfg.precio_override !== undefined && cfg.precio_override !== ''
          ? Number(cfg.precio_override)
          : null;
      const durOverride =
        cfg.duracion_override_min !== null &&
        cfg.duracion_override_min !== undefined &&
        cfg.duracion_override_min !== ''
          ? Number(cfg.duracion_override_min)
          : null;

      if (precioOverride !== null && (Number.isNaN(precioOverride) || precioOverride < 0)) {
        throw createHttpError(400, 'El precio personalizado por sede debe ser mayor o igual a 0.');
      }
      if (durOverride !== null && (!Number.isInteger(durOverride) || durOverride <= 0)) {
        throw createHttpError(400, 'La duración personalizada por sede (duracion_override_min) debe ser un entero mayor a 0.');
      }

      await client.query(
        `INSERT INTO servicio_sede (servicio_id, sede_id, activo, precio_override, duracion_override_min, updated_at)
         VALUES ($1, $2, $3, $4, $5, NOW())
         ON CONFLICT (servicio_id, sede_id)
         DO UPDATE SET
           activo = EXCLUDED.activo,
           precio_override = EXCLUDED.precio_override,
           duracion_override_min = EXCLUDED.duracion_override_min,
           updated_at = NOW()`,
        [servicioId, sId, activo, precioOverride, durOverride]
      );
    }
    return;
  }

  // Sembrar todas las sedes activas si se crea sin array explícito
  await client.query(
    `INSERT INTO servicio_sede (servicio_id, sede_id, activo)
     SELECT $1, id, $2
       FROM sedes
      WHERE activo IS DISTINCT FROM FALSE
     ON CONFLICT (servicio_id, sede_id) DO NOTHING`,
    [servicioId, defaultActivo]
  );
}

async function createServicio(payload, uploadedFile = null) {
  const nombre = (payload.nombre || '').toString().trim();
  const categoria = (payload.categoria || 'Cabello').toString().trim();
  const descripcion = (payload.descripcion || '').toString().trim();
  const precioBase = Number(payload.precio_base ?? payload.precio ?? 0);
  const duracion = Number(payload.duracion_base_min || 60);
  const tipoCabello = (payload.tipo_cabello_compatible || '').toString().trim() || null;
  const nivelDanio = (payload.nivel_danio_minimo || '').toString().trim() || null;
  const quitarImagen = parseBoolFlag(payload.quitar_imagen, false);
  const imagenUrl = uploadedFile
    ? `/uploads/servicios/${uploadedFile.filename}`
    : (quitarImagen ? null : ((payload.imagen_url || '').toString().trim() || null));
  const estado = payload.estado !== undefined
    ? parseBoolFlag(payload.estado, true)
    : parseBoolFlag(payload.activo, true);
  const sedesConfig = parseSedesConfig(payload.sedes_config);

  if (!nombre || Number.isNaN(precioBase) || precioBase < 0 || !Number.isFinite(duracion) || duracion <= 0) {
    safeRemoveFile(uploadedFile?.path);
    throw createHttpError(400, 'Nombre, precio válido y duración en minutos son requeridos.');
  }
  try {
    assertHairService({ nombre, categoria });
  } catch (err) {
    safeRemoveFile(uploadedFile?.path);
    throw err;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO servicios (
         nombre, categoria, descripcion, precio_base, duracion_base_min,
         tipo_cabello_compatible, nivel_danio_minimo, imagen_url, estado
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, nombre, categoria, COALESCE(descripcion, '') AS descripcion,
                 precio_base::float AS precio_base, precio_base::float AS precio,
                 duracion_base_min::int AS duracion_base_min,
                 tipo_cabello_compatible, nivel_danio_minimo, imagen_url,
                 estado AS activo, estado`,
      [nombre, categoria, descripcion, precioBase, duracion, tipoCabello, nivelDanio, imagenUrl, estado]
    );

    await syncServicioSedes(client, rows[0].id, sedesConfig, estado);
    await client.query('COMMIT');

    const enriched = await attachSedesConfigToServicios(rows);
    return enriched[0];
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_rollbackErr) {
      // ignore
    }
    safeRemoveFile(uploadedFile?.path);
    throw err;
  } finally {
    client.release();
  }
}

async function updateServicio(id, payload, uploadedFile = null) {
  const nombre = (payload.nombre || '').toString().trim();
  const categoria = (payload.categoria || 'Cabello').toString().trim();
  const descripcion = (payload.descripcion || '').toString().trim();
  const precioBase = Number(payload.precio_base ?? payload.precio ?? 0);
  const duracion = Number(payload.duracion_base_min || 60);
  const tipoCabello = (payload.tipo_cabello_compatible || '').toString().trim() || null;
  const nivelDanio = (payload.nivel_danio_minimo || '').toString().trim() || null;
  const quitarImagen = parseBoolFlag(payload.quitar_imagen, false);
  const estado = payload.estado !== undefined
    ? parseBoolFlag(payload.estado, true)
    : parseBoolFlag(payload.activo, true);
  const sedesConfig = parseSedesConfig(payload.sedes_config);

  if (!nombre || Number.isNaN(precioBase) || precioBase < 0 || !Number.isFinite(duracion) || duracion <= 0) {
    safeRemoveFile(uploadedFile?.path);
    throw createHttpError(400, 'Datos de servicio inválidos.');
  }
  try {
    assertHairService({ nombre, categoria });
  } catch (err) {
    safeRemoveFile(uploadedFile?.path);
    throw err;
  }

  const client = await pool.connect();
  let previousImagenUrl = null;
  let finalImagenUrl = null;
  try {
    await client.query('BEGIN');
    const currentRes = await client.query(
      'SELECT id, imagen_url FROM servicios WHERE id = $1 LIMIT 1',
      [id]
    );
    if (currentRes.rows.length === 0) {
      throw createHttpError(404, 'Servicio no encontrado.');
    }

    previousImagenUrl = currentRes.rows[0].imagen_url || null;
    if (uploadedFile) {
      finalImagenUrl = `/uploads/servicios/${uploadedFile.filename}`;
    } else if (quitarImagen) {
      finalImagenUrl = null;
    } else if (payload.imagen_url !== undefined) {
      finalImagenUrl = (payload.imagen_url || '').toString().trim() || null;
    } else {
      finalImagenUrl = previousImagenUrl;
    }

    const { rows } = await client.query(
      `UPDATE servicios
          SET nombre = $1,
              categoria = $2,
              descripcion = $3,
              precio_base = $4,
              duracion_base_min = $5,
              tipo_cabello_compatible = COALESCE($6, tipo_cabello_compatible),
              nivel_danio_minimo = COALESCE($7, nivel_danio_minimo),
              imagen_url = $8,
              estado = $9
        WHERE id = $10
        RETURNING id, nombre, categoria, COALESCE(descripcion, '') AS descripcion,
                  precio_base::float AS precio_base, precio_base::float AS precio,
                  duracion_base_min::int AS duracion_base_min,
                  tipo_cabello_compatible, nivel_danio_minimo, imagen_url,
                  estado AS activo, estado`,
      [nombre, categoria, descripcion, precioBase, duracion, tipoCabello, nivelDanio, finalImagenUrl, estado, id]
    );

    if (Array.isArray(sedesConfig)) {
      await syncServicioSedes(client, id, sedesConfig, estado);
    }

    await client.query('COMMIT');
    if (uploadedFile || quitarImagen) {
      safeRemoveOldLocalServicioImagen(previousImagenUrl, finalImagenUrl);
    }
    const enriched = await attachSedesConfigToServicios(rows);
    return enriched[0];
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_rollbackErr) {
      // ignore
    }
    safeRemoveFile(uploadedFile?.path);
    throw err;
  } finally {
    client.release();
  }
}

async function updateServicioSede(servicioId, sedeId, payload) {
  const hasServicioSede = await hasTable('servicio_sede');
  if (!hasServicioSede) {
    throw createHttpError(
      503,
      'La tabla servicio_sede aún no existe. Ejecuta backend/database_update.sql.'
    );
  }
  const activo = payload.activo !== false;
  const precioOverride =
    payload.precio_override !== null && payload.precio_override !== undefined && payload.precio_override !== ''
      ? Number(payload.precio_override)
      : null;
  const durOverride =
    payload.duracion_override_min !== null &&
    payload.duracion_override_min !== undefined &&
    payload.duracion_override_min !== ''
      ? Number(payload.duracion_override_min)
      : null;

  if (precioOverride !== null && (Number.isNaN(precioOverride) || precioOverride < 0)) {
    throw createHttpError(400, 'El precio personalizado por sede debe ser mayor o igual a 0.');
  }
  if (durOverride !== null && (!Number.isInteger(durOverride) || durOverride <= 0)) {
    throw createHttpError(400, 'La duración personalizada por sede (duracion_override_min) debe ser un entero mayor a 0.');
  }

  await query(
    `INSERT INTO servicio_sede (servicio_id, sede_id, activo, precio_override, duracion_override_min, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (servicio_id, sede_id)
     DO UPDATE SET
       activo = EXCLUDED.activo,
       precio_override = EXCLUDED.precio_override,
       duracion_override_min = EXCLUDED.duracion_override_min,
       updated_at = NOW()`,
    [servicioId, sedeId, activo, precioOverride, durOverride]
  );

  const all = await listServiciosAdmin();
  const updated = all.find((s) => s.id === Number(servicioId));
  if (!updated) throw createHttpError(404, 'Servicio no encontrado.');
  return updated;
}

async function updateServicioSedesBulk(servicioId, sedesConfig) {
  const hasServicioSede = await hasTable('servicio_sede');
  if (!hasServicioSede) {
    throw createHttpError(
      503,
      'La tabla servicio_sede aún no existe. Ejecuta backend/database_update.sql.'
    );
  }
  if (!Array.isArray(sedesConfig) || sedesConfig.length === 0) {
    throw createHttpError(400, 'Se requiere sedes_config con al menos una sede.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existsRes = await client.query('SELECT id FROM servicios WHERE id = $1 LIMIT 1', [servicioId]);
    if (existsRes.rows.length === 0) {
      throw createHttpError(404, 'Servicio no encontrado.');
    }
    await syncServicioSedes(client, servicioId, sedesConfig, true);
    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_rollbackErr) {
      // ignore
    }
    throw err;
  } finally {
    client.release();
  }
  const all = await listServiciosAdmin();
  return all.find((s) => s.id === Number(servicioId));
}

async function deleteServicio(id) {
  const { rows } = await query('UPDATE servicios SET estado = FALSE WHERE id = $1 RETURNING id', [id]);
  if (rows.length === 0) {
    throw createHttpError(404, 'Servicio no encontrado.');
  }
  return { message: 'Servicio desactivado correctamente.', id };
}

async function toggleServicioEstado(id, estado) {
  const nextEstado = parseBoolFlag(estado, true);
  const { rows } = await query(
    `UPDATE servicios
        SET estado = $1
      WHERE id = $2
      RETURNING id, nombre, categoria, COALESCE(descripcion, '') AS descripcion,
                precio_base::float AS precio_base, precio_base::float AS precio,
                duracion_base_min::int AS duracion_base_min,
                tipo_cabello_compatible, nivel_danio_minimo, imagen_url,
                estado AS activo, estado`,
    [nextEstado, id]
  );
  if (rows.length === 0) {
    throw createHttpError(404, 'Servicio no encontrado.');
  }
  const enriched = await attachSedesConfigToServicios(rows);
  return enriched[0];
}

// ================= PROMOCIONES POR SEDE =================
async function selectPromocionById(id) {
  const hasPromoSrv = await hasColumn('promociones', 'servicio_id');
  const servicioCols = hasPromoSrv
    ? 'p.servicio_id, srv.nombre AS servicio_nombre,'
    : 'NULL::int AS servicio_id, NULL::text AS servicio_nombre,';
  const servicioJoin = hasPromoSrv ? 'LEFT JOIN servicios srv ON srv.id = p.servicio_id' : '';

  const { rows } = await query(
    `SELECT p.id, p.titulo, p.descripcion,
            p.precio_oferta::float AS precio_oferta,
            p.precio_oferta::float AS precio_promocional,
            p.sede_id, COALESCE(s.nombre, 'Todas las sedes') AS sede_nombre,
            ${servicioCols}
            TO_CHAR(p.fecha_inicio, 'YYYY-MM-DD') AS fecha_inicio,
            TO_CHAR(p.fecha_fin, 'YYYY-MM-DD') AS fecha_fin,
            p.imagen_url, p.estado::text AS estado,
            (p.estado::text = 'ACTIVA') AS activo
       FROM promociones p
       LEFT JOIN sedes s ON s.id = p.sede_id
       ${servicioJoin}
      WHERE p.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function listPromocionesAdmin({ sedeId = null } = {}) {
  const hasPromoSrv = await hasColumn('promociones', 'servicio_id');
  const servicioCols = hasPromoSrv
    ? 'p.servicio_id, srv.nombre AS servicio_nombre,'
    : 'NULL::int AS servicio_id, NULL::text AS servicio_nombre,';
  const servicioJoin = hasPromoSrv ? 'LEFT JOIN servicios srv ON srv.id = p.servicio_id' : '';

  const params = [];
  let whereClause = '';
  if (sedeId) {
    params.push(Number(sedeId));
    whereClause = `WHERE (p.sede_id = $1 OR p.sede_id IS NULL)`;
  }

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

function addDaysIso(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

async function createPromocion(payload, file = null) {
  try {
    const titulo = (payload.titulo || '').toString().trim();
    const descripcion = (payload.descripcion || titulo).toString().trim();
    const precioOferta = Number(payload.precio_oferta ?? payload.precio_promocional ?? 0);
    const sedeId = payload.sede_id ? Number(payload.sede_id) : null;
    const servicioId = payload.servicio_id ? Number(payload.servicio_id) : null;
    const fechaInicio = (payload.fecha_inicio || '').toString().trim();
    const fechaFin = (payload.fecha_fin || '').toString().trim();
    const uploadedImagenUrl = file ? `/uploads/promociones/${file.filename}` : null;
    const imagenUrl =
      uploadedImagenUrl || ((payload.imagen_url || '').toString().trim() || null);
    const estado =
      payload.activo === false ||
      payload.activo === 'false' ||
      payload.estado === 'INACTIVA'
        ? 'INACTIVA'
        : 'ACTIVA';

    if (!titulo || Number.isNaN(precioOferta) || precioOferta < 0) {
      throw createHttpError(400, 'Título y precio de oferta válidos son obligatorios.');
    }
    if (!fechaInicio || !fechaFin) {
      throw createHttpError(
        400,
        'Las fechas de inicio y fin son obligatorias porque la promoción tiene vigencia limitada.'
      );
    }
    if (!isValidIsoDate(fechaInicio) || !isValidIsoDate(fechaFin) || fechaInicio > fechaFin) {
      throw createHttpError(400, 'Rango de fechas inválido (fecha_inicio debe ser <= fecha_fin).');
    }

    const hasPromoSrv = await hasColumn('promociones', 'servicio_id');
    const { rows } = hasPromoSrv
      ? await query(
          `INSERT INTO promociones (
             titulo, descripcion, precio_oferta, sede_id, servicio_id, fecha_inicio, fecha_fin, imagen_url, estado
           )
           VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9::estado_promo)
           RETURNING id`,
          [titulo, descripcion, precioOferta, sedeId, servicioId, fechaInicio, fechaFin, imagenUrl, estado]
        )
      : await query(
          `INSERT INTO promociones (
             titulo, descripcion, precio_oferta, sede_id, fecha_inicio, fecha_fin, imagen_url, estado
           )
           VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, $8::estado_promo)
           RETURNING id`,
          [titulo, descripcion, precioOferta, sedeId, fechaInicio, fechaFin, imagenUrl, estado]
        );

    return selectPromocionById(rows[0].id);
  } catch (err) {
    safeRemoveFile(file?.path);
    throw err;
  }
}

async function updatePromocion(id, payload, file = null) {
  try {
    const titulo = (payload.titulo || '').toString().trim();
    const descripcion = (payload.descripcion || titulo).toString().trim();
    const precioOferta = Number(payload.precio_oferta ?? payload.precio_promocional ?? 0);
    const sedeId = payload.sede_id ? Number(payload.sede_id) : null;
    const servicioId = payload.servicio_id ? Number(payload.servicio_id) : null;
    const fechaInicio = (payload.fecha_inicio || '').toString().trim();
    const fechaFin = (payload.fecha_fin || '').toString().trim();
    const estado =
      payload.activo === false ||
      payload.activo === 'false' ||
      payload.estado === 'INACTIVA'
        ? 'INACTIVA'
        : 'ACTIVA';

    if (!titulo || Number.isNaN(precioOferta) || precioOferta < 0) {
      throw createHttpError(400, 'Título y precio de oferta válidos son obligatorios.');
    }
    if (!fechaInicio || !fechaFin) {
      throw createHttpError(
        400,
        'Las fechas de inicio y fin son obligatorias porque la promoción tiene vigencia limitada.'
      );
    }
    if (!isValidIsoDate(fechaInicio) || !isValidIsoDate(fechaFin) || fechaInicio > fechaFin) {
      throw createHttpError(400, 'Rango de fechas inválido (fecha_inicio debe ser <= fecha_fin).');
    }

    const prevRes = await query('SELECT id, imagen_url FROM promociones WHERE id = $1 LIMIT 1', [id]);
    if (prevRes.rows.length === 0) {
      throw createHttpError(404, 'Promoción no encontrada.');
    }
    const previousImagenUrl = prevRes.rows[0].imagen_url || null;
    const uploadedImagenUrl = file ? `/uploads/promociones/${file.filename}` : null;
    const quitarImagen = parseBoolFlag(payload.quitar_imagen, false);

    let nextImagenUrl = previousImagenUrl;
    if (uploadedImagenUrl) {
      nextImagenUrl = uploadedImagenUrl;
    } else if (quitarImagen) {
      nextImagenUrl = null;
    } else if (payload.imagen_url !== undefined) {
      const trimmed = String(payload.imagen_url || '').trim();
      nextImagenUrl = trimmed || null;
    }

    const hasPromoSrv = await hasColumn('promociones', 'servicio_id');
    if (hasPromoSrv) {
      await query(
        `UPDATE promociones
            SET titulo = $1, descripcion = $2, precio_oferta = $3,
                sede_id = $4, servicio_id = $5, fecha_inicio = $6::date, fecha_fin = $7::date,
                imagen_url = $8, estado = $9::estado_promo
          WHERE id = $10`,
        [titulo, descripcion, precioOferta, sedeId, servicioId, fechaInicio, fechaFin, nextImagenUrl, estado, id]
      );
    } else {
      await query(
        `UPDATE promociones
            SET titulo = $1, descripcion = $2, precio_oferta = $3,
                sede_id = $4, fecha_inicio = $5::date, fecha_fin = $6::date,
                imagen_url = $7, estado = $8::estado_promo
          WHERE id = $9`,
        [titulo, descripcion, precioOferta, sedeId, fechaInicio, fechaFin, nextImagenUrl, estado, id]
      );
    }

    if (uploadedImagenUrl || quitarImagen) {
      safeRemoveOldLocalPromoImagen(previousImagenUrl, nextImagenUrl);
    }

    return selectPromocionById(id);
  } catch (err) {
    safeRemoveFile(file?.path);
    throw err;
  }
}

async function deletePromocion(id) {
  const { rows } = await query(
    "UPDATE promociones SET estado = 'INACTIVA'::estado_promo WHERE id = $1 RETURNING id",
    [id]
  );
  if (rows.length === 0) {
    throw createHttpError(404, 'Promoción no encontrada.');
  }
  return { message: 'Promoción desactivada.', id };
}

async function togglePromocionEstado(id, payload = {}) {
  const isActive = payload.activo !== undefined
    ? parseBoolFlag(payload.activo, true)
    : (payload.estado || '').toString().toUpperCase() !== 'INACTIVA';
  const nextEstado = isActive ? 'ACTIVA' : 'INACTIVA';
  const { rows } = await query(
    'UPDATE promociones SET estado = $1::estado_promo WHERE id = $2 RETURNING id',
    [nextEstado, id]
  );
  if (rows.length === 0) {
    throw createHttpError(404, 'Promoción no encontrada.');
  }
  return selectPromocionById(id);
}

// ================= USUARIOS =================
async function listClientesAdmin({ sedeId = null, filtro = null, search = '' } = {}) {
  const supportsAvatarUrl = await hasColumn('usuarios', 'avatar_url');
  const supportsGoogleId = await hasColumn('usuarios', 'google_id');
  const supportsDni = await hasColumn('usuarios', 'dni');
  const supportsFechaReg = await hasColumn('usuarios', 'fecha_registro');
  const supportsCreatedAt = await hasColumn('usuarios', 'created_at');

  const avatarCol = supportsAvatarUrl ? 'u.avatar_url,' : 'NULL::text AS avatar_url,';
  const googleCol = supportsGoogleId ? '(u.google_id IS NOT NULL) AS es_google,' : 'FALSE AS es_google,';
  const dniCol = supportsDni ? "COALESCE(u.dni, '') AS dni," : "''::text AS dni,";
  const tsExpr = supportsFechaReg && supportsCreatedAt
    ? 'COALESCE(u.fecha_registro, u.created_at, NOW())'
    : supportsFechaReg
      ? 'COALESCE(u.fecha_registro, NOW())'
      : supportsCreatedAt
        ? 'COALESCE(u.created_at, NOW())'
        : 'NOW()';

  const todayLima = getLimaTodayIso();
  const conditions = ["UPPER(TRIM(u.rol::text)) IN ('CLIENTE', 'CLIENTA')"];
  const params = [todayLima];

  if (sedeId) {
    params.push(Number(sedeId));
    conditions.push(`(u.sede_id = $${params.length} OR u.sede_id IS NULL)`);
  }
  if (search && search.trim()) {
    params.push(`%${search.trim()}%`);
    const dniSearch = supportsDni ? ` OR u.dni ILIKE $${params.length}` : '';
    conditions.push(
      `(u.nombre_completo ILIKE $${params.length} OR u.email ILIKE $${params.length} OR u.telefono ILIKE $${params.length}${dniSearch})`
    );
  }

  const { rows } = await query(
    `SELECT u.id,
            u.nombre_completo,
            u.nombre_completo AS nombre,
            u.email,
            u.telefono,
            ${dniCol}
            UPPER(u.rol::text) AS rol_raw,
            u.sede_id,
            ${avatarCol}
            ${googleCol}
            s.nombre AS sede_nombre,
            ${tsExpr} AS fecha_registro,
            TO_CHAR(${tsExpr} AT TIME ZONE 'America/Lima', 'YYYY-MM-DD HH24:MI') AS fecha_registro_lima,
            ((${tsExpr} AT TIME ZONE 'America/Lima')::date = $1::date) AS registrado_hoy,
            (${tsExpr} >= NOW() - INTERVAL '7 days') AS es_reciente,
            (
              SELECT COUNT(*)::int
                FROM citas c
               WHERE c.cliente_id = u.id AND UPPER(c.estado::text) <> 'CANCELADA'
            ) AS total_citas,
            (
              SELECT COUNT(*)::int
                FROM citas c
               WHERE c.cliente_id = u.id AND UPPER(c.estado::text) = 'COMPLETADA'
            ) AS citas_completadas,
            (
              SELECT TO_CHAR(MAX(c.fecha_cita), 'YYYY-MM-DD')
                FROM citas c
               WHERE c.cliente_id = u.id AND UPPER(c.estado::text) <> 'CANCELADA'
            ) AS ultima_cita_fecha
       FROM usuarios u
       LEFT JOIN sedes s ON s.id = u.sede_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY ${tsExpr} DESC, u.id DESC`,
    params
  );

  const enriched = rows.map((r) => {
    const emailLower = (r.email || '').toLowerCase();
    const metodoRegistro = r.es_google
      ? 'GOOGLE'
      : emailLower.endsWith('@ccentesalon.local')
        ? 'PRESENCIAL'
        : 'APP';
    return {
      ...r,
      rol: normalizeRole(r.rol_raw),
      metodo_registro: metodoRegistro,
      es_registrada_apk: !emailLower.endsWith('@ccentesalon.local'),
    };
  });

  const filterKey = (filtro || '').toString().trim().toLowerCase();
  const filtered = enriched.filter((c) => {
    if (!filterKey || filterKey === 'all' || filterKey === 'todos') return true;
    if (filterKey === 'hoy') return c.registrado_hoy === true;
    if (filterKey === 'recientes') return c.es_reciente === true || c.registrado_hoy === true;
    if (filterKey === 'google') return c.metodo_registro === 'GOOGLE';
    if (filterKey === 'app') return c.metodo_registro === 'APP';
    if (filterKey === 'presencial') return c.metodo_registro === 'PRESENCIAL';
    if (filterKey === 'sin_citas') return Number(c.total_citas || 0) === 0;
    return true;
  });

  const resumen = {
    total: enriched.length,
    registrados_hoy: enriched.filter((c) => c.registrado_hoy).length,
    recientes_7_dias: enriched.filter((c) => c.es_reciente).length,
    con_google: enriched.filter((c) => c.metodo_registro === 'GOOGLE').length,
    sin_citas: enriched.filter((c) => Number(c.total_citas || 0) === 0).length,
  };

  return { clientes: filtered, resumen };
}

async function listUsuarios({ rol = null, sedeId = null } = {}) {
  const supportsAvatarUrl = await hasColumn('usuarios', 'avatar_url');
  const supportsGoogleId = await hasColumn('usuarios', 'google_id');
  const supportsDni = await hasColumn('usuarios', 'dni');
  const avatarCol = supportsAvatarUrl ? 'u.avatar_url,' : 'NULL::text AS avatar_url,';
  const googleCol = supportsGoogleId ? '(u.google_id IS NOT NULL) AS es_google,' : 'FALSE AS es_google,';
  const dniCol = supportsDni ? "COALESCE(u.dni, '') AS dni," : "''::text AS dni,";
  const conditions = [];
  const params = [];

  if (rol) {
    const normalized = normalizeRole(rol);
    if (normalized === 'ADMIN') {
      conditions.push("UPPER(u.rol::text) IN ('ADMIN', 'ADMINISTRADOR', 'ADMINISTRADORA')");
    } else {
      params.push(normalized);
      conditions.push(`UPPER(u.rol::text) = $${params.length}`);
    }
  }
  if (sedeId) {
    params.push(Number(sedeId));
    conditions.push(`u.sede_id = $${params.length}`);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT u.id,
            u.nombre_completo,
            u.nombre_completo AS nombre,
            u.email,
            u.telefono,
            ${dniCol}
            UPPER(u.rol::text) AS rol_raw,
            u.sede_id,
            ${avatarCol}
            ${googleCol}
            s.nombre AS sede_nombre,
            u.fecha_registro,
            TO_CHAR(u.fecha_registro AT TIME ZONE 'America/Lima', 'YYYY-MM-DD HH24:MI') AS fecha_registro_lima
       FROM usuarios u
       LEFT JOIN sedes s ON s.id = u.sede_id
       ${whereClause}
      ORDER BY u.rol ASC, u.fecha_registro DESC NULLS LAST, u.nombre_completo ASC`,
    params
  );

  return rows.map((r) => ({
    ...r,
    rol: normalizeRole(r.rol_raw),
  }));
}

async function createUsuario(payload, file = null) {
  try {
    const nombreCompleto = (
      payload.nombre_completo || `${payload.nombre || ''} ${payload.apellido || ''}`
    )
      .toString()
      .trim();
    const email = (payload.email || '').toString().trim().toLowerCase();
    const telefono = (payload.telefono || '000000000').toString().trim() || '000000000';
    const dni = (payload.dni || '').toString().replace(/\D/g, '');
    const password = (payload.password || '').toString();
    const rol = normalizeRole(payload.rol || 'CLIENTE');
    const sedeId = payload.sede_id ? Number(payload.sede_id) : null;

    if (!nombreCompleto || !email || !isValidRole(rol)) {
      throw createHttpError(400, 'Nombre completo, email y rol válido son requeridos.');
    }
    if (!/^\d{8}$/.test(dni) || /^0+$/.test(dni)) {
      throw createHttpError(400, 'Ingresa un número de DNI válido (8 dígitos).');
    }
    if (['ESTILISTA', 'ASISTENTE', 'ADMIN'].includes(rol) && !email.endsWith('@ccentesalon.com')) {
      throw createHttpError(
        400,
        'El correo del personal (Estilista, Asistente o Admin) debe pertenecer obligatoriamente al dominio @ccentesalon.com.'
      );
    }
    assertPasswordMeetsStandards(password);

    const supportsDni = await hasColumn('usuarios', 'dni');
    if (!supportsDni) {
      await query('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS dni VARCHAR(12)');
    }

    const dup = await query('SELECT id FROM usuarios WHERE LOWER(email) = LOWER($1)', [email]);
    if (dup.rows.length > 0) {
      throw createHttpError(409, 'El correo ya está registrado.');
    }
    const dupDni = await query('SELECT id FROM usuarios WHERE dni = $1 LIMIT 1', [dni]);
    if (dupDni.rows.length > 0) {
      throw createHttpError(409, 'El número de DNI ya está registrado.');
    }

    const supportsAvatarUrl = await hasColumn('usuarios', 'avatar_url');
    const uploadedAvatarUrl = file ? `/uploads/avatars/${file.filename}` : null;
    const rawAvatarUrl =
      uploadedAvatarUrl ||
      (payload.avatar_url && String(payload.avatar_url).trim()
        ? String(payload.avatar_url).trim()
        : null);

    if (rawAvatarUrl && !supportsAvatarUrl) {
      await query('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS avatar_url TEXT');
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const hasAvatarNow = Boolean(rawAvatarUrl) || supportsAvatarUrl;

    const { rows } = hasAvatarNow
      ? await query(
          `INSERT INTO usuarios (nombre_completo, email, telefono, dni, password_hash, rol, sede_id, avatar_url)
           VALUES ($1, $2, $3, $4, $5, $6::rol_usuario, $7, $8)
           RETURNING id`,
          [nombreCompleto, email, telefono, dni, passwordHash, rol, sedeId, rawAvatarUrl]
        )
      : await query(
          `INSERT INTO usuarios (nombre_completo, email, telefono, dni, password_hash, rol, sede_id)
           VALUES ($1, $2, $3, $4, $5, $6::rol_usuario, $7)
           RETURNING id`,
          [nombreCompleto, email, telefono, dni, passwordHash, rol, sedeId]
        );

    const avatarCol = hasAvatarNow ? 'u.avatar_url,' : 'NULL::text AS avatar_url,';
    const full = await query(
      `SELECT u.id, u.nombre_completo, u.nombre_completo AS nombre, u.email, u.telefono,
              COALESCE(u.dni, '') AS dni,
              UPPER(u.rol::text) AS rol, u.sede_id, ${avatarCol} s.nombre AS sede_nombre
         FROM usuarios u
         LEFT JOIN sedes s ON s.id = u.sede_id
        WHERE u.id = $1`,
      [rows[0].id]
    );
    return {
      ...full.rows[0],
      rol: normalizeRole(full.rows[0].rol),
    };
  } catch (err) {
    safeRemoveFile(file?.path);
    throw err;
  }
}

async function updateUsuario(id, payload, file = null) {
  try {
    const nombreCompleto = (
      payload.nombre_completo || `${payload.nombre || ''} ${payload.apellido || ''}`
    )
      .toString()
      .trim();
    const rawEmail = payload.email !== undefined ? payload.email.toString().trim().toLowerCase() : null;
    const rawDni = payload.dni !== undefined ? payload.dni.toString().replace(/\D/g, '') : null;
    const telefono = (payload.telefono || '000000000').toString().trim() || '000000000';
    const rol = normalizeRole(payload.rol || 'CLIENTE');
    const sedeId = payload.sede_id ? Number(payload.sede_id) : null;
    const newPassword = (payload.password || '').toString();

    if (!nombreCompleto || !isValidRole(rol)) {
      throw createHttpError(400, 'Nombre completo y rol válido son requeridos.');
    }

    const supportsAvatarUrl = await hasColumn('usuarios', 'avatar_url');
    const uploadedAvatarUrl = file ? `/uploads/avatars/${file.filename}` : null;
    const quitarAvatar = parseBoolFlag(payload.quitar_avatar, false);

    if ((uploadedAvatarUrl || quitarAvatar) && !supportsAvatarUrl) {
      await query('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS avatar_url TEXT');
    }

    const prevRes = await query(
      supportsAvatarUrl || uploadedAvatarUrl || quitarAvatar
        ? 'SELECT id, email, avatar_url FROM usuarios WHERE id = $1 LIMIT 1'
        : 'SELECT id, email, NULL::text AS avatar_url FROM usuarios WHERE id = $1 LIMIT 1',
      [id]
    );
    if (prevRes.rows.length === 0) {
      throw createHttpError(404, 'Usuario no encontrado.');
    }
    const previousAvatar = prevRes.rows[0].avatar_url || null;
    const finalEmail = rawEmail !== null ? rawEmail : (prevRes.rows[0].email || '').toLowerCase();

    if (!finalEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(finalEmail)) {
      throw createHttpError(400, 'Ingresa un correo electrónico válido.');
    }
    if (['ESTILISTA', 'ASISTENTE', 'ADMIN'].includes(rol) && !finalEmail.endsWith('@ccentesalon.com')) {
      throw createHttpError(
        400,
        'El correo del personal (Estilista, Asistente o Admin) debe terminar obligatoriamente en @ccentesalon.com.'
      );
    }
    if (rawEmail !== null && finalEmail !== (prevRes.rows[0].email || '').toLowerCase()) {
      const dupEmail = await query(
        'SELECT id FROM usuarios WHERE LOWER(email) = LOWER($1) AND id <> $2 LIMIT 1',
        [finalEmail, id]
      );
      if (dupEmail.rows.length > 0) {
        throw createHttpError(409, 'Este correo ya está siendo utilizado por otro usuario.');
      }
    }

    const supportsDni = await hasColumn('usuarios', 'dni');
    if (rawDni !== null && !supportsDni) {
      await query('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS dni VARCHAR(12)');
    }
    const finalDni = rawDni !== null ? rawDni : (prevRes.rows[0].dni || '');
    if (rawDni !== null) {
      if (!/^\d{8}$/.test(finalDni) || /^0+$/.test(finalDni)) {
        throw createHttpError(400, 'Ingresa un número de DNI válido (8 dígitos).');
      }
      const dupDni = await query(
        'SELECT id FROM usuarios WHERE dni = $1 AND id <> $2 LIMIT 1',
        [finalDni, id]
      );
      if (dupDni.rows.length > 0) {
        throw createHttpError(409, 'Este número de DNI ya está siendo utilizado por otro usuario.');
      }
    }

    let nextAvatar = previousAvatar;
    if (uploadedAvatarUrl) {
      nextAvatar = uploadedAvatarUrl;
    } else if (quitarAvatar) {
      nextAvatar = null;
    } else if (payload.avatar_url !== undefined) {
      const trimmed = String(payload.avatar_url || '').trim();
      nextAvatar = trimmed || null;
    }

    const canWriteAvatar = supportsAvatarUrl || Boolean(uploadedAvatarUrl) || quitarAvatar;
    const setParts = [
      'nombre_completo = $1',
      'email = $2',
      'telefono = $3',
      'rol = $4::rol_usuario',
      'sede_id = $5',
    ];
    const params = [nombreCompleto, finalEmail, telefono, rol, sedeId];
    if (rawDni !== null) {
      params.push(finalDni);
      setParts.push(`dni = $${params.length}`);
    }

    if (newPassword.trim().length > 0) {
      assertPasswordMeetsStandards(newPassword.trim());
      const passwordHash = await bcrypt.hash(newPassword.trim(), 10);
      params.push(passwordHash);
      setParts.push(`password_hash = $${params.length}`);
    }
    if (canWriteAvatar) {
      params.push(nextAvatar);
      setParts.push(`avatar_url = $${params.length}`);
    }
    params.push(id);

    await query(
      `UPDATE usuarios SET ${setParts.join(', ')} WHERE id = $${params.length}`,
      params
    );

    if (uploadedAvatarUrl || quitarAvatar) {
      safeRemoveOldLocalAvatar(previousAvatar, nextAvatar);
    }

    const avatarCol = canWriteAvatar ? 'u.avatar_url,' : 'NULL::text AS avatar_url,';
    const full = await query(
      `SELECT u.id, u.nombre_completo, u.nombre_completo AS nombre, u.email, u.telefono,
              UPPER(u.rol::text) AS rol, u.sede_id, ${avatarCol} s.nombre AS sede_nombre
         FROM usuarios u
         LEFT JOIN sedes s ON s.id = u.sede_id
        WHERE u.id = $1`,
      [id]
    );
    return {
      ...full.rows[0],
      rol: normalizeRole(full.rows[0].rol),
    };
  } catch (err) {
    safeRemoveFile(file?.path);
    throw err;
  }
}

async function changeUsuarioPassword(id, payload = {}) {
  const newPassword = (
    payload.new_password ?? payload.nueva_password ?? payload.password ?? ''
  ).toString();
  const confirmPassword = payload.confirm_password ?? payload.confirmar_password;

  if (confirmPassword !== undefined && confirmPassword.toString() !== newPassword) {
    throw createHttpError(400, 'La contraseña y su confirmación no coinciden.');
  }

  const strength = assertPasswordMeetsStandards(newPassword);
  const existing = await query('SELECT id, nombre_completo, rol::text AS rol FROM usuarios WHERE id = $1 LIMIT 1', [id]);
  if (existing.rows.length === 0) {
    throw createHttpError(404, 'Usuario no encontrado.');
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  await query('UPDATE usuarios SET password_hash = $1 WHERE id = $2', [passwordHash, id]);

  return {
    message: `Contraseña actualizada para ${existing.rows[0].nombre_completo}.`,
    id: Number(id),
    rol: normalizeRole(existing.rows[0].rol),
    strength: strength.label,
    level: strength.level,
  };
}

async function deleteUsuario(id, currentAdminId) {
  if (Number(id) === Number(currentAdminId)) {
    throw createHttpError(400, 'No puedes eliminar tu propia cuenta administrativa activa.');
  }
  const existing = await query('SELECT id FROM usuarios WHERE id = $1 LIMIT 1', [id]);
  if (existing.rows.length === 0) {
    throw createHttpError(404, 'Usuario no encontrado.');
  }
  const citasRef = await query(
    'SELECT 1 FROM citas WHERE cliente_id = $1 OR estilista_id = $1 LIMIT 1',
    [id]
  );
  if (citasRef.rows.length > 0) {
    throw createHttpError(
      409,
      'No se puede eliminar este miembro porque tiene citas registradas en el historial.'
    );
  }
  await query('DELETE FROM usuarios WHERE id = $1', [id]);
  return { message: 'Usuario eliminado correctamente.', id: Number(id) };
}

module.exports = {
  getResumen,
  listSedesAdmin,
  updateSede,
  listServiciosAdmin,
  createServicio,
  updateServicio,
  updateServicioSede,
  updateServicioSedesBulk,
  deleteServicio,
  toggleServicioEstado,
  listPromocionesAdmin,
  createPromocion,
  updatePromocion,
  deletePromocion,
  togglePromocionEstado,
  listUsuarios,
  listClientesAdmin,
  createUsuario,
  updateUsuario,
  changeUsuarioPassword,
  deleteUsuario,
};
