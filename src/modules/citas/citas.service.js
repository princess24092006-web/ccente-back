const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool, query } = require('../../config/db');
const { hasColumn, hasTable } = require('../../utils/dbHelpers');
const { ROLES, isStaffManagerRole } = require('../../utils/roles');
const {
  SALON_OPEN_MIN,
  SALON_LAST_START_MIN,
  SALON_CLOSE_MIN,
  SLOT_STEP_MIN,
  timeStrToMinutes,
  minutesToTimeStr,
  getLimaNowParts,
  isValidIsoDate,
} = require('../../utils/time');

const ALLOWED_TRANSITIONS = Object.freeze({
  PENDIENTE_WHATSAPP: ['CONFIRMADA', 'CANCELADA'],
  PENDIENTE: ['CONFIRMADA', 'CANCELADA'],
  CONFIRMADA: ['EN_PROCESO', 'COMPLETADA', 'CANCELADA'],
  EN_PROCESO: ['COMPLETADA', 'CANCELADA'],
  COMPLETADA: [],
  CANCELADA: [],
});

const CITA_SELECT_SQL = `
  SELECT c.id,
         c.cliente_id,
         c.estilista_id,
         c.servicio_id,
         c.sede_id,
         TO_CHAR(c.fecha_cita, 'YYYY-MM-DD') AS fecha,
         TO_CHAR(c.fecha_cita, 'YYYY-MM-DD') AS fecha_cita,
         TO_CHAR(c.hora_inicio, 'HH24:MI') AS hora_inicio,
         TO_CHAR(c.hora_fin, 'HH24:MI') AS hora_fin,
         c.duracion_calculada_min,
         c.monto_total::float AS monto_total,
         c.monto_total::float AS precio_total,
         UPPER(c.estado::text) AS estado,
         UPPER(COALESCE(c.origen, 'APP')) AS origen,
         c.notas_diagnostico AS notas,
         c.notas_diagnostico,
         c.whatsapp_token_confirmacion,
         c.fecha_creacion,
         s.nombre AS sede_nombre,
         srv.nombre AS servicio_nombre,
         srv.categoria AS servicio_categoria,
         COALESCE(cli.nombre_completo, 'Cliente') AS cliente_nombre,
         COALESCE(cli.telefono, '') AS cliente_telefono,
         COALESCE(cli.dni, '') AS cliente_dni,
         est.nombre_completo AS estilista_nombre
    FROM citas c
    LEFT JOIN sedes s ON s.id = c.sede_id
    LEFT JOIN servicios srv ON srv.id = c.servicio_id
    LEFT JOIN usuarios cli ON cli.id = c.cliente_id
    LEFT JOIN usuarios est ON est.id = c.estilista_id
`;

function createHttpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

async function getAllowedEstadosCita(dbClient = null) {
  const runner = dbClient ? dbClient.query.bind(dbClient) : query;
  const { rows } = await runner(
    `SELECT e.enumlabel
       FROM pg_type t
       JOIN pg_enum e ON t.oid = e.enumtypid
      WHERE t.typname = 'estado_cita'
      ORDER BY e.enumsortorder`
  );
  if (rows.length === 0) {
    return ['PENDIENTE_WHATSAPP', 'CONFIRMADA', 'EN_PROCESO', 'COMPLETADA', 'CANCELADA'];
  }
  return rows.map((r) => r.enumlabel.toUpperCase());
}

async function getServicioParaSede(servicioId, sedeId, dbClient = null) {
  const runner = dbClient ? dbClient.query.bind(dbClient) : query;
  const hasServicioSede = await hasTable('servicio_sede', dbClient);

  if (hasServicioSede) {
    const { rows } = await runner(
      `SELECT srv.id,
              srv.nombre,
              srv.categoria,
              COALESCE(ss.precio_override, srv.precio_base)::float AS precio_base,
              COALESCE(ss.duracion_override_min, srv.duracion_base_min)::int AS duracion_base_min,
              COALESCE(srv.estado, TRUE) AS servicio_activo,
              COALESCE(ss.activo, TRUE) AS sede_activo
         FROM servicios srv
         LEFT JOIN servicio_sede ss
           ON ss.servicio_id = srv.id AND ss.sede_id = $2
        WHERE srv.id = $1
        LIMIT 1`,
      [servicioId, sedeId]
    );
    if (rows.length === 0) return null;
    const row = rows[0];
    return {
      ...row,
      disponible: row.servicio_activo !== false && row.sede_activo !== false,
    };
  }

  const { rows } = await runner(
    `SELECT id, nombre, categoria,
            precio_base::float AS precio_base,
            duracion_base_min::int AS duracion_base_min,
            COALESCE(estado, TRUE) AS servicio_activo
       FROM servicios
      WHERE id = $1
      LIMIT 1`,
    [servicioId]
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  return {
    ...row,
    sede_activo: true,
    disponible: row.servicio_activo !== false,
  };
}

async function getEstilistasDeSede(sedeId, dbClient = null) {
  const runner = dbClient ? dbClient.query.bind(dbClient) : query;
  const supportsAvatarUrl = await hasColumn('usuarios', 'avatar_url', dbClient);
  const avatarCol = supportsAvatarUrl ? 'u.avatar_url,' : 'NULL::text AS avatar_url,';
  const { rows } = await runner(
    `SELECT u.id,
            u.nombre_completo,
            u.sede_id,
            ${avatarCol}
            s.nombre AS sede_nombre
       FROM usuarios u
       LEFT JOIN sedes s ON s.id = u.sede_id
      WHERE UPPER(TRIM(u.rol::text)) = 'ESTILISTA'
        AND (u.sede_id = $1 OR u.sede_id IS NULL)
      ORDER BY u.nombre_completo ASC, u.id ASC`,
    [sedeId]
  );
  return rows;
}

async function getCitasActivasEnFecha(fecha, dbClient = null) {
  const runner = dbClient ? dbClient.query.bind(dbClient) : query;
  const { rows } = await runner(
    `SELECT id,
            sede_id,
            estilista_id,
            TO_CHAR(hora_inicio, 'HH24:MI') AS hora_inicio,
            TO_CHAR(hora_fin, 'HH24:MI') AS hora_fin,
            UPPER(estado::text) AS estado
       FROM citas
      WHERE fecha_cita = $1::date
        AND UPPER(estado::text) <> 'CANCELADA'
      ORDER BY hora_inicio ASC`,
    [fecha]
  );

  return rows
    .map((r) => ({
      id: r.id,
      sede_id: r.sede_id,
      estilista_id: r.estilista_id,
      inicio: timeStrToMinutes(r.hora_inicio),
      fin: timeStrToMinutes(r.hora_fin),
      hora_inicio: r.hora_inicio,
      hora_fin: r.hora_fin,
      estado: r.estado,
    }))
    .filter((r) => r.inicio !== null && r.fin !== null);
}

/**
 * Evalúa disponibilidad anti-solapamiento considerando:
 * 1. Cruce directo de la estilista (si estilistaId != null), incluso entre sedes.
 * 2. Capacidad real de estilistas en la sede para citas walk-in / "cualquiera disponible"
 *    y para reservas con estilista fija cuando coexisten citas con estilista_id IS NULL.
 */
function checkIntervalAvailability({
  sedeId,
  startMin,
  endMin,
  estilistaId,
  estilistasSede,
  citasFecha,
  excludeCitaId = null,
}) {
  const activeCitas = excludeCitaId
    ? citasFecha.filter((c) => c.id !== excludeCitaId)
    : citasFecha;

  if (estilistaId !== null && estilistaId !== undefined) {
    const directConflict = activeCitas.find(
      (c) => c.estilista_id === estilistaId && c.inicio < endMin && c.fin > startMin
    );
    if (directConflict) {
      return {
        available: false,
        reason: `Estilista ocupada (${directConflict.hora_inicio} - ${directConflict.hora_fin})`,
        conflict: directConflict,
      };
    }
  }

  // Caso borde: si no hubiera estilistas registradas aún en la sede, evitar doble cruce simple
  if (estilistasSede.length === 0) {
    const sedeConflict = activeCitas.find(
      (c) => c.sede_id === sedeId && c.inicio < endMin && c.fin > startMin
    );
    if (sedeConflict) {
      return {
        available: false,
        reason: `Ocupado (${sedeConflict.hora_inicio} - ${sedeConflict.hora_fin})`,
        conflict: sedeConflict,
      };
    }
    return { available: true, reason: null, conflict: null };
  }

  const sedeEstilistaIds = new Set(estilistasSede.map((e) => e.id));
  const criticalPoints = [startMin];
  for (const c of activeCitas) {
    if (c.inicio > startMin && c.inicio < endMin) {
      criticalPoints.push(c.inicio);
    }
  }

  for (const t of criticalPoints) {
    const busyOtherSede = new Set();
    let inSedeAtT = 0;
    let firstConflict = null;

    for (const c of activeCitas) {
      if (c.inicio <= t && c.fin > t) {
        if (c.sede_id === sedeId) {
          inSedeAtT += 1;
          if (!firstConflict) firstConflict = c;
        } else if (c.estilista_id !== null && sedeEstilistaIds.has(c.estilista_id)) {
          busyOtherSede.add(c.estilista_id);
        }
      }
    }

    const availableCapacity = Math.max(0, estilistasSede.length - busyOtherSede.size);
    if (inSedeAtT >= availableCapacity) {
      return {
        available: false,
        reason: firstConflict
          ? `Sin cupos libres (${firstConflict.hora_inicio} - ${firstConflict.hora_fin})`
          : 'Sin estilistas disponibles en este horario',
        conflict: firstConflict,
      };
    }
  }

  return { available: true, reason: null, conflict: null };
}

async function getDisponibilidad({ sedeId, fecha, servicioId, estilistaId, duracionMinParam }) {
  if (!sedeId || !isValidIsoDate(fecha)) {
    throw createHttpError(400, 'Se requiere sede_id válido y fecha en formato YYYY-MM-DD.');
  }

  const sedeRes = await query(
    'SELECT id, nombre FROM sedes WHERE id = $1 AND activo IS DISTINCT FROM FALSE LIMIT 1',
    [sedeId]
  );
  if (sedeRes.rows.length === 0) {
    throw createHttpError(404, 'Sede no encontrada o inactiva.');
  }

  let duracionMin = duracionMinParam ? Number(duracionMinParam) : 60;
  if (servicioId) {
    const srv = await getServicioParaSede(servicioId, sedeId);
    if (!srv || !srv.disponible) {
      throw createHttpError(404, 'Servicio no disponible en esta sede.');
    }
    duracionMin = Number(srv.duracion_base_min || 60);
  }

  const estilistasSede = await getEstilistasDeSede(sedeId);
  if (estilistaId !== null && !estilistasSede.some((e) => e.id === estilistaId)) {
    throw createHttpError(400, 'La estilista seleccionada no pertenece a esta sede.');
  }

  const citasFecha = await getCitasActivasEnFecha(fecha);
  const limaNow = getLimaNowParts();

  const slots = [];
  for (let startMin = SALON_OPEN_MIN; startMin <= SALON_LAST_START_MIN; startMin += SLOT_STEP_MIN) {
    const endMin = startMin + duracionMin;
    let disponible = true;
    let motivo = null;
    let estilistasDisponiblesIds = [];

    if (endMin > SALON_CLOSE_MIN) {
      disponible = false;
      motivo = 'Excede horario de cierre (21:00)';
    } else if (fecha < limaNow.dateIso || (fecha === limaNow.dateIso && startMin <= limaNow.minutesOfDay)) {
      disponible = false;
      motivo = 'Horario pasado';
    } else {
      for (const est of estilistasSede) {
        const estCheck = checkIntervalAvailability({
          sedeId,
          startMin,
          endMin,
          estilistaId: est.id,
          estilistasSede,
          citasFecha,
        });
        if (estCheck.available) {
          estilistasDisponiblesIds.push(est.id);
        }
      }

      const check = checkIntervalAvailability({
        sedeId,
        startMin,
        endMin,
        estilistaId,
        estilistasSede,
        citasFecha,
      });
      if (!check.available) {
        disponible = false;
        motivo = check.reason;
      }
    }

    slots.push({
      hora_inicio: minutesToTimeStr(startMin),
      hora_fin: minutesToTimeStr(endMin),
      disponible,
      motivo,
      estilistas_disponibles_ids: estilistasDisponiblesIds,
    });
  }

  const ocupadosSede = citasFecha
    .filter((c) => c.sede_id === sedeId && (estilistaId === null || c.estilista_id === estilistaId))
    .map(({ id, estilista_id, hora_inicio, hora_fin }) => ({
      id,
      estilista_id,
      hora_inicio,
      hora_fin,
    }));

  return {
    sede_id: sedeId,
    fecha,
    servicio_id: servicioId,
    estilista_id: estilistaId,
    duracion_calculada_min: duracionMin,
    capacidad_estilistas: estilistasSede.length,
    estilistas_sede: estilistasSede,
    slots,
    ocupados: ocupadosSede,
  };
}

async function resolveOrCreateWalkInClienteId(client, clienteNombre, clienteTelefono, clienteDni, sedeId) {
  const cleanDni = (clienteDni || '').toString().replace(/\D/g, '');
  if (/^\d{8}$/.test(cleanDni) && !/^0+$/.test(cleanDni)) {
    const byDni = await client.query(
      "SELECT id FROM usuarios WHERE dni = $1 AND UPPER(rol::text) IN ('CLIENTE', 'CLIENTA') LIMIT 1",
      [cleanDni]
    );
    if (byDni.rows.length > 0) return byDni.rows[0].id;
  }

  const phone = (clienteTelefono || '').trim();
  if (phone && phone !== '000000000') {
    const byPhone = await client.query(
      "SELECT id FROM usuarios WHERE TRIM(telefono) = $1 AND UPPER(rol::text) IN ('CLIENTE', 'CLIENTA') LIMIT 1",
      [phone]
    );
    if (byPhone.rows.length > 0) return byPhone.rows[0].id;
  }

  const slug = crypto.randomBytes(4).toString('hex');
  const email = `presencial.${slug}@ccentesalon.local`;
  const passHash = await bcrypt.hash(crypto.randomBytes(12).toString('hex'), 8);
  const dniVal = (/^\d{8}$/.test(cleanDni) && !/^0+$/.test(cleanDni)) ? cleanDni : null;
  const created = await client.query(
    `INSERT INTO usuarios (nombre_completo, email, telefono, dni, password_hash, rol, sede_id)
     VALUES ($1, $2, $3, $4, $5, 'CLIENTE'::rol_usuario, $6)
     RETURNING id`,
    [clienteNombre || 'Cliente Presencial', email, phone || '000000000', dniVal, passHash, sedeId]
  );
  return created.rows[0].id;
}

async function crearCita({ user, payload }) {
  const sedeId = Number(payload.sede_id);
  const servicioId = Number(payload.servicio_id);
  const promocionId = payload.promocion_id ? Number(payload.promocion_id) : null;
  const estilistaId = payload.estilista_id ? Number(payload.estilista_id) : null;
  const fecha = (payload.fecha || payload.fecha_cita || '').toString().trim();
  const horaInicioRaw = (payload.hora_inicio || '').toString().trim();
  let notas = (payload.notas || payload.notas_diagnostico || '').toString().trim();

  const startMin = timeStrToMinutes(horaInicioRaw);
  if (!sedeId || !servicioId || !isValidIsoDate(fecha) || startMin === null) {
    throw createHttpError(
      400,
      'Datos incompletos o inválidos (sede_id, servicio_id, fecha YYYY-MM-DD, hora_inicio HH:MM).'
    );
  }

  const isStaff = isStaffManagerRole(user.rol);
  const origen = isStaff && (payload.origen || '').toString().toUpperCase() === 'PRESENCIAL'
    ? 'PRESENCIAL'
    : 'APP';

  let clienteId = user.id;
  const clienteNombre = (payload.cliente_nombre || '').toString().trim();
  const clienteTelefono = (payload.cliente_telefono || '').toString().trim();
  const clienteDni = (payload.cliente_dni || payload.dni || '').toString().replace(/\D/g, '');

  if (isStaff) {
    clienteId = payload.cliente_id ? Number(payload.cliente_id) : null;
    if (!clienteId && !clienteNombre) {
      throw createHttpError(400, 'Indica cliente_id o el nombre del cliente presencial.');
    }
    if (!clienteId && clienteDni && (!/^\d{8}$/.test(clienteDni) || /^0+$/.test(clienteDni))) {
      throw createHttpError(400, 'Ingresa un número de DNI válido (8 dígitos) para la nueva clienta.');
    }
  }

  const client = await pool.connect();
  try {
    const allowedEstados = await getAllowedEstadosCita(client);
    const requestedEstado = (payload.estado || '').toString().trim().toUpperCase();
    const estadoInicial = isStaff && allowedEstados.includes(requestedEstado)
      ? requestedEstado
      : origen === 'PRESENCIAL'
        ? 'CONFIRMADA'
        : 'PENDIENTE_WHATSAPP';

    await client.query('BEGIN');
    // Lock global de fecha para evitar carreras incluso con estilistas multi-sede
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`citas:${fecha}`]);

    const sedeRes = await client.query(
      'SELECT id, nombre FROM sedes WHERE id = $1 AND activo IS DISTINCT FROM FALSE LIMIT 1',
      [sedeId]
    );
    if (sedeRes.rows.length === 0) {
      throw createHttpError(404, 'La sede seleccionada no está disponible.');
    }

    if (!clienteId && isStaff) {
      clienteId = await resolveOrCreateWalkInClienteId(
        client,
        clienteNombre,
        clienteTelefono,
        clienteDni,
        sedeId
      );
    }

    const servicio = await getServicioParaSede(servicioId, sedeId, client);
    if (!servicio || !servicio.disponible) {
      throw createHttpError(404, 'El servicio seleccionado no está disponible en esta sede.');
    }

    const duracionMin = Number(servicio.duracion_base_min || 60);
    const endMin = startMin + duracionMin;

    if (startMin < SALON_OPEN_MIN || endMin > SALON_CLOSE_MIN) {
      throw createHttpError(
        400,
        'El horario debe estar dentro de la atención del salón (09:00 a 21:00).'
      );
    }

    const limaNow = getLimaNowParts();
    const graceMin = origen === 'PRESENCIAL' && isStaff ? 15 : 0;
    if (fecha < limaNow.dateIso || (fecha === limaNow.dateIso && startMin < limaNow.minutesOfDay - graceMin)) {
      throw createHttpError(400, 'No es posible agendar citas en fechas u horarios pasados.');
    }

    const estilistasSede = await getEstilistasDeSede(sedeId, client);
    if (estilistaId !== null && !estilistasSede.some((e) => e.id === estilistaId)) {
      throw createHttpError(400, 'La estilista seleccionada no está disponible en esta sede.');
    }

    let montoTotal = Number(servicio.precio_base || 0);
    let validPromocionId = null;
    if (promocionId) {
      const hasPromoSrv = await hasColumn('promociones', 'servicio_id', client);
      const promoRes = await client.query(
        `SELECT id, titulo, precio_oferta, sede_id,
                TO_CHAR(fecha_inicio, 'YYYY-MM-DD') AS fecha_inicio,
                TO_CHAR(fecha_fin, 'YYYY-MM-DD') AS fecha_fin
                ${hasPromoSrv ? ', servicio_id' : ''}
           FROM promociones
          WHERE id = $1 AND estado::text = 'ACTIVA'
          LIMIT 1`,
        [promocionId]
      );
      if (promoRes.rows.length === 0) {
        throw createHttpError(404, 'La promoción seleccionada no está vigente.');
      }
      const promo = promoRes.rows[0];
      if (promo.sede_id !== null && Number(promo.sede_id) !== sedeId) {
        throw createHttpError(400, 'Esta promoción no aplica en la sede seleccionada.');
      }
      if ((promo.fecha_inicio && fecha < promo.fecha_inicio) || (promo.fecha_fin && fecha > promo.fecha_fin)) {
        throw createHttpError(400, 'La fecha seleccionada está fuera de la vigencia de la promoción.');
      }
      if (hasPromoSrv && promo.servicio_id && Number(promo.servicio_id) !== servicioId) {
        throw createHttpError(400, 'La promoción aplica a otro servicio capilar.');
      }
      validPromocionId = promo.id;
      if (promo.precio_oferta !== null) {
        montoTotal = Number(promo.precio_oferta);
      }
      const tag = `[Promo: ${promo.titulo}]`;
      notas = notas ? `${tag} ${notas}` : tag;
    }

    const citasFecha = await getCitasActivasEnFecha(fecha, client);
    const availability = checkIntervalAvailability({
      sedeId,
      startMin,
      endMin,
      estilistaId,
      estilistasSede,
      citasFecha,
    });

    if (!availability.available) {
      const c = availability.conflict;
      const detail = c
        ? `Horario ocupado: se solapa con otra cita de ${c.hora_inicio} a ${c.hora_fin}.`
        : 'No hay estilistas disponibles en esta sede para el horario seleccionado.';
      throw createHttpError(409, detail, { conflicto: c || null });
    }

    const horaInicioStr = minutesToTimeStr(startMin);
    const horaFinStr = minutesToTimeStr(endMin);
    const hasCitaPromoCol = await hasColumn('citas', 'promocion_id', client);

    const insertSql = hasCitaPromoCol
      ? `INSERT INTO citas (
           cliente_id, estilista_id, servicio_id, sede_id, promocion_id,
           fecha_cita, hora_inicio, hora_fin, duracion_calculada_min, monto_total,
           estado, origen, notas_diagnostico
         )
         VALUES ($1, $2, $3, $4, $5, $6::date, $7::time, $8::time, $9, $10, $11::estado_cita, $12, $13)
         RETURNING id`
      : `INSERT INTO citas (
           cliente_id, estilista_id, servicio_id, sede_id,
           fecha_cita, hora_inicio, hora_fin, duracion_calculada_min, monto_total,
           estado, origen, notas_diagnostico
         )
         VALUES ($1, $2, $3, $4, $5::date, $6::time, $7::time, $8, $9, $10::estado_cita, $11, $12)
         RETURNING id`;

    const insertParams = hasCitaPromoCol
      ? [
          clienteId,
          estilistaId,
          servicioId,
          sedeId,
          validPromocionId,
          fecha,
          horaInicioStr,
          horaFinStr,
          duracionMin,
          montoTotal,
          estadoInicial,
          origen,
          notas || null,
        ]
      : [
          clienteId,
          estilistaId,
          servicioId,
          sedeId,
          fecha,
          horaInicioStr,
          horaFinStr,
          duracionMin,
          montoTotal,
          estadoInicial,
          origen,
          notas || null,
        ];

    const insertRes = await client.query(insertSql, insertParams);
    const { rows: fullRows } = await client.query(`${CITA_SELECT_SQL} WHERE c.id = $1`, [
      insertRes.rows[0].id,
    ]);

    await client.query('COMMIT');
    return fullRows[0];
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
}

async function listMisCitas(clienteId) {
  const { rows } = await query(
    `${CITA_SELECT_SQL}
      WHERE c.cliente_id = $1
      ORDER BY c.fecha_cita DESC, c.hora_inicio DESC`,
    [clienteId]
  );
  return rows;
}

async function listCitasEstilista({ user, estilistaIdParam, fecha }) {
  const isStaff = isStaffManagerRole(user.rol);
  const targetEstilistaId = isStaff && estilistaIdParam ? Number(estilistaIdParam) : user.id;

  const params = [targetEstilistaId];
  const conditions = ['c.estilista_id = $1'];

  if (fecha && isValidIsoDate(fecha)) {
    params.push(fecha);
    conditions.push(`c.fecha_cita = $${params.length}::date`);
  }

  const { rows } = await query(
    `${CITA_SELECT_SQL}
      WHERE ${conditions.join(' AND ')}
      ORDER BY c.fecha_cita ASC, c.hora_inicio ASC`,
    params
  );
  return rows;
}

async function listCitasGlobal({ user, fecha, sedeId, estilistaId, sinAsignar, estado }) {
  if (!isStaffManagerRole(user.rol)) {
    throw createHttpError(403, 'Solo recepción o administración puede ver la agenda global.');
  }

  const conditions = [];
  const params = [];

  if (fecha && isValidIsoDate(fecha)) {
    params.push(fecha);
    conditions.push(`c.fecha_cita = $${params.length}::date`);
  }
  if (sedeId) {
    params.push(Number(sedeId));
    conditions.push(`c.sede_id = $${params.length}`);
  }
  if (sinAsignar === true || sinAsignar === 'true') {
    conditions.push('c.estilista_id IS NULL');
  } else if (estilistaId) {
    params.push(Number(estilistaId));
    conditions.push(`c.estilista_id = $${params.length}`);
  }
  if (estado) {
    params.push(estado.toString().toUpperCase());
    conditions.push(`UPPER(c.estado::text) = $${params.length}`);
  }

  const hasFidelidad = await hasTable('fidelidad_movimientos');
  const fidelidadCol = hasFidelidad
    ? `, EXISTS (
         SELECT 1 FROM fidelidad_movimientos fm
          WHERE fm.cita_id = c.id AND fm.tipo = 'MARCACION'
       ) AS fidelidad_marcada`
    : ', FALSE AS fidelidad_marcada';

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT base.* ${fidelidadCol.replace(/c\.id/g, 'base.id')}
       FROM (
         ${CITA_SELECT_SQL}
         ${whereClause}
         ORDER BY c.fecha_cita ASC, c.hora_inicio ASC, c.id DESC
       ) base`,
    params
  );
  return rows;
}

async function actualizarEstado({ citaId, nuevoEstadoRaw, user }) {
  const nuevoEstado = (nuevoEstadoRaw || '').toString().trim().toUpperCase();
  const allowedEstados = await getAllowedEstadosCita();

  if (!allowedEstados.includes(nuevoEstado)) {
    throw createHttpError(
      400,
      `Estado "${nuevoEstado}" no disponible en estado_cita. Permitidos: ${allowedEstados.join(', ')}`
    );
  }

  const existingRes = await query(
    'SELECT *, UPPER(estado::text) AS estado_actual FROM citas WHERE id = $1 LIMIT 1',
    [citaId]
  );
  if (existingRes.rows.length === 0) {
    throw createHttpError(404, 'Cita no encontrada.');
  }
  const cita = existingRes.rows[0];
  const estadoActual = cita.estado_actual;

  if (user.rol === ROLES.CLIENTE) {
    if (cita.cliente_id !== user.id || nuevoEstado !== 'CANCELADA') {
      throw createHttpError(403, 'Solo puedes cancelar tus propias citas.');
    }
  } else if (user.rol === ROLES.ESTILISTA) {
    if (
      cita.estilista_id !== user.id ||
      !['CONFIRMADA', 'EN_PROCESO', 'COMPLETADA'].includes(nuevoEstado)
    ) {
      throw createHttpError(403, 'Como estilista solo puedes actualizar tus citas asignadas.');
    }
  } else if (!isStaffManagerRole(user.rol)) {
    throw createHttpError(403, 'No tienes permisos para actualizar citas.');
  }

  if (estadoActual === nuevoEstado) {
    const { rows } = await query(`${CITA_SELECT_SQL} WHERE c.id = $1`, [citaId]);
    return rows[0];
  }

  const nextAllowed = ALLOWED_TRANSITIONS[estadoActual] || [];
  if (user.rol !== ROLES.ADMIN && !nextAllowed.includes(nuevoEstado)) {
    throw createHttpError(
      409,
      `Transición inválida de ${estadoActual} a ${nuevoEstado}. Siguientes permitidos: ${
        nextAllowed.length ? nextAllowed.join(', ') : 'ninguno (estado final)'
      }.`
    );
  }

  await query('UPDATE citas SET estado = $1::estado_cita WHERE id = $2', [nuevoEstado, citaId]);
  const { rows } = await query(`${CITA_SELECT_SQL} WHERE c.id = $1`, [citaId]);
  return rows[0];
}

async function asignarEstilista({ citaId, estilistaId, user }) {
  if (!isStaffManagerRole(user.rol)) {
    throw createHttpError(403, 'Solo recepción o administración puede asignar estilistas.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const citaRes = await client.query(
      `SELECT id, sede_id,
              TO_CHAR(fecha_cita, 'YYYY-MM-DD') AS fecha,
              TO_CHAR(hora_inicio, 'HH24:MI') AS hora_inicio,
              TO_CHAR(hora_fin, 'HH24:MI') AS hora_fin,
              UPPER(estado::text) AS estado
         FROM citas
        WHERE id = $1
        FOR UPDATE`,
      [citaId]
    );
    if (citaRes.rows.length === 0) {
      throw createHttpError(404, 'Cita no encontrada.');
    }

    const cita = citaRes.rows[0];
    if (cita.estado === 'CANCELADA' || cita.estado === 'COMPLETADA') {
      throw createHttpError(409, `No se puede reasignar una cita en estado ${cita.estado}.`);
    }

    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`citas:${cita.fecha}`]);

    const estilistasSede = await getEstilistasDeSede(cita.sede_id, client);
    if (estilistaId !== null && !estilistasSede.some((e) => e.id === estilistaId)) {
      throw createHttpError(400, 'La estilista seleccionada no pertenece a la sede de la cita.');
    }

    const startMin = timeStrToMinutes(cita.hora_inicio);
    const endMin = timeStrToMinutes(cita.hora_fin);
    const citasFecha = await getCitasActivasEnFecha(cita.fecha, client);

    const check = checkIntervalAvailability({
      sedeId: cita.sede_id,
      startMin,
      endMin,
      estilistaId,
      estilistasSede,
      citasFecha,
      excludeCitaId: citaId,
    });

    if (!check.available) {
      const c = check.conflict;
      throw createHttpError(
        409,
        c
          ? `Conflicto horario: la estilista o sede ya está ocupada de ${c.hora_inicio} a ${c.hora_fin}.`
          : 'No hay capacidad disponible para esta asignación.'
      );
    }

    await client.query('UPDATE citas SET estilista_id = $1 WHERE id = $2', [estilistaId, citaId]);
    const { rows } = await client.query(`${CITA_SELECT_SQL} WHERE c.id = $1`, [citaId]);
    await client.query('COMMIT');
    return rows[0];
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
}

module.exports = {
  getDisponibilidad,
  crearCita,
  listMisCitas,
  listCitasEstilista,
  listCitasGlobal,
  actualizarEstado,
  asignarEstilista,
  checkIntervalAvailability,
};
