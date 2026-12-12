const { pool, query } = require('../../config/db');
const { hasTable, hasColumn } = require('../../utils/dbHelpers');

const DEFAULT_META_SELLOS = 5;
const DEFAULT_CANJE_MENSAJE = 'TU TARJETA YA FUE CANJEADA';

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function ensureFidelidadTables(dbClient = null) {
  const hasCuentas = await hasTable('fidelidad_cuentas', dbClient);
  const hasMovs = await hasTable('fidelidad_movimientos', dbClient);
  const hasSedeCol = hasCuentas ? await hasColumn('fidelidad_cuentas', 'sede_id', dbClient) : false;
  if (!hasCuentas || !hasMovs || !hasSedeCol) {
    throw createHttpError(
      503,
      'Las tablas de fidelidad por sede aún no están actualizadas. Ejecuta backend/database_update.sql.'
    );
  }
}

async function resolveSedeInfo(sedeId, fallbackSedeId = null, dbClient = null) {
  const runner = dbClient ? dbClient.query.bind(dbClient) : query;
  const requestedId = sedeId ? Number(sedeId) : (fallbackSedeId ? Number(fallbackSedeId) : null);

  if (requestedId) {
    const res = await runner(
      'SELECT id, nombre FROM sedes WHERE id = $1 LIMIT 1',
      [requestedId]
    );
    if (res.rows.length > 0) {
      return res.rows[0];
    }
    if (sedeId) {
      throw createHttpError(404, 'Sede no encontrada para tarjeta de fidelidad.');
    }
  }

  const firstRes = await runner(
    'SELECT id, nombre FROM sedes WHERE activo IS DISTINCT FROM FALSE ORDER BY id ASC LIMIT 1'
  );
  if (firstRes.rows.length === 0) {
    throw createHttpError(404, 'No hay sedes activas registradas.');
  }
  return firstRes.rows[0];
}

async function listNotificacionesCliente(clienteId, dbClient = null) {
  const hasNotif = await hasTable('notificaciones', dbClient);
  if (!hasNotif) return [];
  const runner = dbClient ? dbClient.query.bind(dbClient) : query;
  const { rows } = await runner(
    `SELECT n.id,
            n.cliente_id,
            n.sede_id,
            s.nombre AS sede_nombre,
            n.admin_id,
            adm.nombre_completo AS admin_nombre,
            n.tipo,
            n.titulo,
            n.mensaje,
            n.leida,
            n.created_at,
            TO_CHAR(n.created_at AT TIME ZONE 'America/Lima', 'YYYY-MM-DD HH24:MI') AS fecha_lima
       FROM notificaciones n
       LEFT JOIN sedes s ON s.id = n.sede_id
       LEFT JOIN usuarios adm ON adm.id = n.admin_id
      WHERE n.cliente_id = $1
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT 30`,
    [clienteId]
  );
  return rows;
}

async function marcarNotificacionesLeidas({ clienteId, notificacionId = null }) {
  const hasNotif = await hasTable('notificaciones');
  if (!hasNotif) return { notificaciones: [], no_leidas: 0 };

  if (notificacionId) {
    await query(
      'UPDATE notificaciones SET leida = TRUE WHERE id = $1 AND cliente_id = $2',
      [Number(notificacionId), Number(clienteId)]
    );
  } else {
    await query(
      'UPDATE notificaciones SET leida = TRUE WHERE cliente_id = $1 AND leida = FALSE',
      [Number(clienteId)]
    );
  }
  const notificaciones = await listNotificacionesCliente(clienteId);
  const noLeidas = notificaciones.filter((n) => !n.leida).length;
  return { notificaciones, no_leidas: noLeidas };
}

async function getProgresoCliente(clienteId, { sedeId = null } = {}) {
  await ensureFidelidadTables();

  const clienteRes = await query(
    `SELECT u.id, u.nombre_completo, u.email, u.telefono, u.sede_id, s.nombre AS sede_nombre
       FROM usuarios u
       LEFT JOIN sedes s ON s.id = u.sede_id
      WHERE u.id = $1
      LIMIT 1`,
    [clienteId]
  );
  if (clienteRes.rows.length === 0) {
    throw createHttpError(404, 'Clienta/cliente no encontrado.');
  }

  const cliente = clienteRes.rows[0];
  const targetSede = await resolveSedeInfo(sedeId, cliente.sede_id);

  const cuentaRes = await query(
    `SELECT fc.cliente_id,
            fc.sede_id,
            s.nombre AS sede_nombre,
            fc.sellos_actuales,
            fc.sellos_totales,
            fc.canjes_totales,
            fc.meta_sellos,
            fc.ultima_marcacion_at,
            fc.updated_at,
            adm.nombre_completo AS actualizado_por_admin
       FROM fidelidad_cuentas fc
       LEFT JOIN sedes s ON s.id = fc.sede_id
       LEFT JOIN usuarios adm ON adm.id = fc.actualizado_por_admin_id
      WHERE fc.cliente_id = $1
        AND fc.sede_id = $2
      LIMIT 1`,
    [clienteId, targetSede.id]
  );

  const cuenta = cuentaRes.rows[0] || {
    cliente_id: Number(clienteId),
    sede_id: targetSede.id,
    sede_nombre: targetSede.nombre,
    sellos_actuales: 0,
    sellos_totales: 0,
    canjes_totales: 0,
    meta_sellos: DEFAULT_META_SELLOS,
    ultima_marcacion_at: null,
    updated_at: null,
    actualizado_por_admin: null,
  };

  const movRes = await query(
    `SELECT fm.id,
            fm.cliente_id,
            fm.cita_id,
            fm.sede_id,
            s.nombre AS sede_nombre,
            fm.admin_id,
            adm.nombre_completo AS admin_nombre,
            fm.tipo,
            fm.cantidad,
            fm.nota,
            fm.created_at
       FROM fidelidad_movimientos fm
       LEFT JOIN sedes s ON s.id = fm.sede_id
       LEFT JOIN usuarios adm ON adm.id = fm.admin_id
      WHERE fm.cliente_id = $1
        AND fm.sede_id = $2
      ORDER BY fm.created_at DESC, fm.id DESC
      LIMIT 30`,
    [clienteId, targetSede.id]
  );

  const citasCompletadasRes = await query(
    `SELECT c.id,
            TO_CHAR(c.fecha_cita, 'YYYY-MM-DD') AS fecha_cita,
            TO_CHAR(c.hora_inicio, 'HH24:MI') AS hora_inicio,
            srv.nombre AS servicio_nombre,
            s.nombre AS sede_nombre,
            c.sede_id,
            EXISTS (
              SELECT 1 FROM fidelidad_movimientos fm
               WHERE fm.cita_id = c.id AND fm.tipo = 'MARCACION'
            ) AS ya_marcada,
            (
              SELECT fm.id FROM fidelidad_movimientos fm
               WHERE fm.cita_id = c.id AND fm.tipo = 'MARCACION'
               ORDER BY fm.id DESC
               LIMIT 1
            ) AS marcacion_id
       FROM citas c
       LEFT JOIN servicios srv ON srv.id = c.servicio_id
       LEFT JOIN sedes s ON s.id = c.sede_id
      WHERE c.cliente_id = $1
        AND c.sede_id = $2
        AND UPPER(c.estado::text) = 'COMPLETADA'
      ORDER BY c.fecha_cita DESC, c.hora_inicio DESC
      LIMIT 15`,
    [clienteId, targetSede.id]
  );

  const cuentasPorSedeRes = await query(
    `SELECT s.id AS sede_id,
            s.nombre AS sede_nombre,
            COALESCE(fc.sellos_actuales, 0)::int AS sellos_actuales,
            COALESCE(fc.sellos_totales, 0)::int AS sellos_totales,
            COALESCE(fc.canjes_totales, 0)::int AS canjes_totales,
            COALESCE(fc.meta_sellos, ${DEFAULT_META_SELLOS})::int AS meta_sellos
       FROM sedes s
       LEFT JOIN fidelidad_cuentas fc
         ON fc.sede_id = s.id AND fc.cliente_id = $1
      WHERE s.activo IS DISTINCT FROM FALSE
      ORDER BY s.id ASC`,
    [clienteId]
  );

  const notificaciones = await listNotificacionesCliente(clienteId);
  const noLeidas = notificaciones.filter((n) => !n.leida).length;

  return {
    cliente,
    sede_actual: targetSede,
    cuenta,
    cuentas_por_sede: cuentasPorSedeRes.rows,
    movimientos: movRes.rows,
    citas_completadas: citasCompletadasRes.rows,
    notificaciones,
    no_leidas: noLeidas,
  };
}

async function listClientesFidelidad({ search = '', sedeId = null } = {}) {
  await ensureFidelidadTables();
  const supportsAvatar = await hasColumn('usuarios', 'avatar_url');
  const supportsDni = await hasColumn('usuarios', 'dni');
  const avatarCol = supportsAvatar ? 'u.avatar_url,' : 'NULL::text AS avatar_url,';
  const dniCol = supportsDni ? "COALESCE(u.dni, '') AS dni," : "''::text AS dni,";

  const conditions = ["UPPER(u.rol::text) IN ('CLIENTE', 'CLIENTA')"];
  const params = [];

  if (search && search.trim()) {
    params.push(`%${search.trim()}%`);
    const dniSearch = supportsDni ? ` OR u.dni ILIKE $${params.length}` : '';
    conditions.push(
      `(u.nombre_completo ILIKE $${params.length} OR u.email ILIKE $${params.length} OR u.telefono ILIKE $${params.length}${dniSearch})`
    );
  }

  let joinCuentaSql;
  let citasCountSql;
  let sedeFidelidadSelect;
  if (sedeId) {
    params.push(Number(sedeId));
    const sedeParam = `$${params.length}`;
    joinCuentaSql = `
      LEFT JOIN sedes sf ON sf.id = ${sedeParam}
      LEFT JOIN fidelidad_cuentas fc
        ON fc.cliente_id = u.id AND fc.sede_id = ${sedeParam}`;
    citasCountSql = `
      (
        SELECT COUNT(*)::int
          FROM citas c
         WHERE c.cliente_id = u.id
           AND c.sede_id = ${sedeParam}
           AND UPPER(c.estado::text) = 'COMPLETADA'
      ) AS citas_completadas`;
    sedeFidelidadSelect = `
      ${sedeParam}::int AS sede_fidelidad_id,
      sf.nombre AS sede_fidelidad_nombre,`;
  } else {
    joinCuentaSql = `
      LEFT JOIN fidelidad_cuentas fc
        ON fc.cliente_id = u.id
       AND fc.sede_id = COALESCE(
         u.sede_id,
         (SELECT id FROM sedes WHERE activo IS DISTINCT FROM FALSE ORDER BY id ASC LIMIT 1)
       )
      LEFT JOIN sedes sf ON sf.id = fc.sede_id`;
    citasCountSql = `
      (
        SELECT COUNT(*)::int
          FROM citas c
         WHERE c.cliente_id = u.id AND UPPER(c.estado::text) = 'COMPLETADA'
      ) AS citas_completadas`;
    sedeFidelidadSelect = `
      fc.sede_id AS sede_fidelidad_id,
      sf.nombre AS sede_fidelidad_nombre,`;
  }

  const { rows } = await query(
    `SELECT u.id AS cliente_id,
            u.nombre_completo,
            u.email,
            u.telefono,
            ${dniCol}
            ${avatarCol}
            u.sede_id,
            s.nombre AS sede_nombre,
            ${sedeFidelidadSelect}
            COALESCE(fc.sellos_actuales, 0)::int AS sellos_actuales,
            COALESCE(fc.sellos_totales, 0)::int AS sellos_totales,
            COALESCE(fc.canjes_totales, 0)::int AS canjes_totales,
            COALESCE(fc.meta_sellos, ${DEFAULT_META_SELLOS})::int AS meta_sellos,
            fc.ultima_marcacion_at,
            ${citasCountSql}
       FROM usuarios u
       LEFT JOIN sedes s ON s.id = u.sede_id
       ${joinCuentaSql}
      WHERE ${conditions.join(' AND ')}
      ORDER BY COALESCE(fc.sellos_actuales, 0) DESC, u.id DESC
      LIMIT 500`,
    params
  );
  return rows;
}

async function insertMovimientoRow(client, { clienteId, citaId, sedeId, adminId, tipo, cantidad, nota }) {
  const hasPuntosCol = await hasColumn('fidelidad_movimientos', 'puntos_o_sellos', client);
  if (hasPuntosCol) {
    await client.query(
      `INSERT INTO fidelidad_movimientos (cliente_id, cita_id, sede_id, admin_id, tipo, cantidad, puntos_o_sellos, nota)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $7)`,
      [clienteId, citaId || null, sedeId, adminId, tipo, cantidad, nota]
    );
  } else {
    await client.query(
      `INSERT INTO fidelidad_movimientos (cliente_id, cita_id, sede_id, admin_id, tipo, cantidad, nota)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [clienteId, citaId || null, sedeId, adminId, tipo, cantidad, nota]
    );
  }
}

async function marcarSello({ adminId, clienteId, citaId = null, sedeId = null, cantidad = 1, nota = '' }) {
  const client = await pool.connect();
  try {
    await ensureFidelidadTables(client);

    const qty = Number(cantidad || 1);
    if (!clienteId || !Number.isInteger(qty) || qty < 1 || qty > 5) {
      throw createHttpError(400, 'cliente_id y cantidad válida (1 a 5 sellos) son requeridos.');
    }

    await client.query('BEGIN');

    const cliRes = await client.query(
      "SELECT id, sede_id, UPPER(rol::text) AS rol FROM usuarios WHERE id = $1 LIMIT 1",
      [clienteId]
    );
    if (cliRes.rows.length === 0) {
      throw createHttpError(404, 'Clienta/cliente no encontrado.');
    }
    if (!['CLIENTE', 'CLIENTA'].includes(cliRes.rows[0].rol)) {
      throw createHttpError(400, 'La marcación de fidelidad aplica únicamente a cuentas CLIENTE.');
    }

    let requestedSedeId = sedeId ? Number(sedeId) : null;
    if (citaId) {
      const citaRes = await client.query(
        `SELECT id, cliente_id, sede_id, UPPER(estado::text) AS estado
           FROM citas
          WHERE id = $1
          LIMIT 1`,
        [citaId]
      );
      if (citaRes.rows.length === 0) {
        throw createHttpError(404, 'Cita asociada no encontrada.');
      }
      const cita = citaRes.rows[0];
      if (Number(cita.cliente_id) !== Number(clienteId)) {
        throw createHttpError(400, 'La cita no pertenece a la clienta seleccionada.');
      }
      if (cita.estado === 'CANCELADA') {
        throw createHttpError(409, 'No se puede marcar fidelidad sobre una cita cancelada.');
      }
      const dupRes = await client.query(
        "SELECT id FROM fidelidad_movimientos WHERE cita_id = $1 AND tipo = 'MARCACION' LIMIT 1",
        [citaId]
      );
      if (dupRes.rows.length > 0) {
        throw createHttpError(409, 'Esta cita ya tiene una marcación de fidelidad registrada.');
      }
      requestedSedeId = cita.sede_id;
    }

    const targetSede = await resolveSedeInfo(requestedSedeId, cliRes.rows[0].sede_id, client);

    await client.query(
      `INSERT INTO fidelidad_cuentas (cliente_id, sede_id, meta_sellos)
       VALUES ($1, $2, ${DEFAULT_META_SELLOS})
       ON CONFLICT (cliente_id, sede_id) DO NOTHING`,
      [clienteId, targetSede.id]
    );

    await client.query(
      `SELECT id FROM fidelidad_cuentas WHERE cliente_id = $1 AND sede_id = $2 FOR UPDATE`,
      [clienteId, targetSede.id]
    );

    await client.query(
      `UPDATE fidelidad_cuentas
          SET sellos_actuales = sellos_actuales + $1,
              sellos_totales = sellos_totales + $1,
              ultima_marcacion_at = NOW(),
              actualizado_por_admin_id = $2,
              updated_at = NOW()
        WHERE cliente_id = $3
          AND sede_id = $4`,
      [qty, adminId, clienteId, targetSede.id]
    );

    await insertMovimientoRow(client, {
      clienteId,
      citaId,
      sedeId: targetSede.id,
      adminId,
      tipo: 'MARCACION',
      cantidad: qty,
      nota: nota && nota.trim() ? nota.trim() : `Marcación de visita capilar (${targetSede.nombre})`,
    });

    await client.query('COMMIT');
    return getProgresoCliente(clienteId, { sedeId: targetSede.id });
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

async function eliminarMarcacion({
  adminId,
  movimientoId = null,
  citaId = null,
  clienteId = null,
  sedeId = null,
}) {
  const client = await pool.connect();
  try {
    await ensureFidelidadTables(client);

    await client.query('BEGIN');

    let movQuerySql;
    let movParams;
    if (movimientoId) {
      movQuerySql = `
        SELECT id, cliente_id, cita_id, sede_id, tipo, cantidad
          FROM fidelidad_movimientos
         WHERE id = $1
         LIMIT 1
         FOR UPDATE`;
      movParams = [Number(movimientoId)];
    } else if (citaId) {
      movQuerySql = `
        SELECT id, cliente_id, cita_id, sede_id, tipo, cantidad
          FROM fidelidad_movimientos
         WHERE cita_id = $1 AND tipo = 'MARCACION'
         ORDER BY id DESC
         LIMIT 1
         FOR UPDATE`;
      movParams = [Number(citaId)];
    } else if (clienteId) {
      const cliRes = await client.query(
        'SELECT id, sede_id FROM usuarios WHERE id = $1 LIMIT 1',
        [Number(clienteId)]
      );
      if (cliRes.rows.length === 0) {
        throw createHttpError(404, 'Clienta/cliente no encontrado.');
      }
      const targetSede = await resolveSedeInfo(sedeId, cliRes.rows[0].sede_id, client);
      movQuerySql = `
        SELECT id, cliente_id, cita_id, sede_id, tipo, cantidad
          FROM fidelidad_movimientos
         WHERE cliente_id = $1
           AND sede_id = $2
           AND tipo = 'MARCACION'
         ORDER BY created_at DESC, id DESC
         LIMIT 1
         FOR UPDATE`;
      movParams = [Number(clienteId), targetSede.id];
    } else {
      throw createHttpError(400, 'Se requiere movimiento_id, cita_id o cliente_id para eliminar marcación.');
    }

    const movRes = await client.query(movQuerySql, movParams);
    if (movRes.rows.length === 0) {
      throw createHttpError(404, 'No se encontró ninguna marcación de sello para eliminar.');
    }

    const mov = movRes.rows[0];
    if (String(mov.tipo).toUpperCase() !== 'MARCACION') {
      throw createHttpError(400, 'Solo se pueden eliminar movimientos de tipo MARCACION.');
    }

    const qty = Math.max(1, Number(mov.cantidad || 1));
    const cliRes = await client.query(
      'SELECT sede_id FROM usuarios WHERE id = $1 LIMIT 1',
      [mov.cliente_id]
    );
    const targetSede = await resolveSedeInfo(mov.sede_id, cliRes.rows[0]?.sede_id, client);

    const accRes = await client.query(
      `SELECT id, sellos_actuales, sellos_totales
         FROM fidelidad_cuentas
        WHERE cliente_id = $1 AND sede_id = $2
        FOR UPDATE`,
      [mov.cliente_id, targetSede.id]
    );

    if (accRes.rows.length > 0) {
      const acc = accRes.rows[0];
      if (Number(acc.sellos_actuales) < qty) {
        throw createHttpError(
          409,
          'No se puede eliminar esta marcación porque los sellos ya fueron canjeados.'
        );
      }
    }

    await client.query('DELETE FROM fidelidad_movimientos WHERE id = $1', [mov.id]);

    const lastRes = await client.query(
      `SELECT MAX(created_at) AS ultima_at
         FROM fidelidad_movimientos
        WHERE cliente_id = $1 AND sede_id = $2 AND tipo = 'MARCACION'`,
      [mov.cliente_id, targetSede.id]
    );
    const ultimaAt = lastRes.rows[0]?.ultima_at || null;

    await client.query(
      `UPDATE fidelidad_cuentas
          SET sellos_actuales = GREATEST(0, sellos_actuales - $1),
              sellos_totales = GREATEST(0, sellos_totales - $1),
              ultima_marcacion_at = $2,
              actualizado_por_admin_id = $3,
              updated_at = NOW()
        WHERE cliente_id = $4
          AND sede_id = $5`,
      [qty, ultimaAt, adminId, mov.cliente_id, targetSede.id]
    );

    await client.query('COMMIT');
    return getProgresoCliente(mov.cliente_id, { sedeId: targetSede.id });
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

async function canjearRecompensa({
  adminId,
  clienteId,
  sedeId = null,
  cantidad = null,
  nota = '',
  mensajeNotificacion = '',
}) {
  const client = await pool.connect();
  try {
    await ensureFidelidadTables(client);

    if (!clienteId) {
      throw createHttpError(400, 'cliente_id es obligatorio.');
    }

    await client.query('BEGIN');

    const cliRes = await client.query(
      'SELECT id, sede_id FROM usuarios WHERE id = $1 LIMIT 1',
      [clienteId]
    );
    if (cliRes.rows.length === 0) {
      throw createHttpError(404, 'Clienta/cliente no encontrado.');
    }

    const targetSede = await resolveSedeInfo(sedeId, cliRes.rows[0].sede_id, client);

    await client.query(
      `INSERT INTO fidelidad_cuentas (cliente_id, sede_id, meta_sellos)
       VALUES ($1, $2, ${DEFAULT_META_SELLOS})
       ON CONFLICT (cliente_id, sede_id) DO NOTHING`,
      [clienteId, targetSede.id]
    );

    const accRes = await client.query(
      `SELECT sellos_actuales, meta_sellos
         FROM fidelidad_cuentas
        WHERE cliente_id = $1 AND sede_id = $2
        FOR UPDATE`,
      [clienteId, targetSede.id]
    );
    const acc = accRes.rows[0];
    const cost = cantidad ? Number(cantidad) : Number(acc.meta_sellos || DEFAULT_META_SELLOS);
    if (!Number.isInteger(cost) || cost <= 0) {
      throw createHttpError(400, 'Cantidad de sellos a canjear inválida.');
    }
    if (acc.sellos_actuales < cost) {
      throw createHttpError(
        409,
        `Sellos insuficientes en Sede ${targetSede.nombre} (${acc.sellos_actuales}/${cost}).`
      );
    }

    await client.query(
      `UPDATE fidelidad_cuentas
          SET sellos_actuales = sellos_actuales - $1,
              canjes_totales = canjes_totales + 1,
              actualizado_por_admin_id = $2,
              updated_at = NOW()
        WHERE cliente_id = $3
          AND sede_id = $4`,
      [cost, adminId, clienteId, targetSede.id]
    );

    const trimmedMsg = (mensajeNotificacion || '').toString().trim();
    const trimmedNota = (nota || '').toString().trim();
    const finalMensaje = trimmedMsg
      ? trimmedMsg
      : trimmedNota
        ? `${DEFAULT_CANJE_MENSAJE} · ${trimmedNota}`
        : DEFAULT_CANJE_MENSAJE;

    await insertMovimientoRow(client, {
      clienteId,
      citaId: null,
      sedeId: targetSede.id,
      adminId,
      tipo: 'CANJE',
      cantidad: -cost,
      nota: trimmedNota || finalMensaje,
    });

    const hasNotif = await hasTable('notificaciones', client);
    if (hasNotif) {
      await client.query(
        `INSERT INTO notificaciones (cliente_id, sede_id, admin_id, tipo, titulo, mensaje)
         VALUES ($1, $2, $3, 'FIDELIDAD_CANJE', $4, $5)`,
        [
          clienteId,
          targetSede.id,
          adminId,
          `Canje de Fidelidad · Sede ${targetSede.nombre}`,
          finalMensaje,
        ]
      );
    }

    await client.query('COMMIT');
    return getProgresoCliente(clienteId, { sedeId: targetSede.id });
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

async function actualizarMeta({ clienteId, sedeId = null, metaSellos }) {
  await ensureFidelidadTables();
  const meta = Number(metaSellos);
  if (!clienteId || !Number.isInteger(meta) || meta < 2 || meta > 20) {
    throw createHttpError(400, 'meta_sellos debe ser un entero entre 2 y 20.');
  }

  const cliRes = await query('SELECT sede_id FROM usuarios WHERE id = $1 LIMIT 1', [clienteId]);
  if (cliRes.rows.length === 0) {
    throw createHttpError(404, 'Clienta/cliente no encontrado.');
  }
  const targetSede = await resolveSedeInfo(sedeId, cliRes.rows[0].sede_id);

  await query(
    `INSERT INTO fidelidad_cuentas (cliente_id, sede_id, meta_sellos)
     VALUES ($1, $2, $3)
     ON CONFLICT (cliente_id, sede_id)
     DO UPDATE SET meta_sellos = EXCLUDED.meta_sellos, updated_at = NOW()`,
    [clienteId, targetSede.id, meta]
  );

  return getProgresoCliente(clienteId, { sedeId: targetSede.id });
}

module.exports = {
  DEFAULT_META_SELLOS,
  DEFAULT_CANJE_MENSAJE,
  getProgresoCliente,
  listClientesFidelidad,
  listNotificacionesCliente,
  marcarNotificacionesLeidas,
  marcarSello,
  eliminarMarcacion,
  canjearRecompensa,
  actualizarMeta,
};
