const express = require('express');
const { verifyAuth, requireRole } = require('../../middleware/auth.middleware');
const fidelidadService = require('./fidelidad.service');

const router = express.Router();

router.use(verifyAuth);

// GET /api/fidelidad/mi-progreso?sede_id=1 (solo lectura para la clienta autenticada)
router.get('/mi-progreso', async (req, res, next) => {
  try {
    const data = await fidelidadService.getProgresoCliente(req.user.id, {
      sedeId: req.query.sede_id ? Number(req.query.sede_id) : null,
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

// GET /api/fidelidad/mis-notificaciones
router.get('/mis-notificaciones', async (req, res, next) => {
  try {
    const notificaciones = await fidelidadService.listNotificacionesCliente(req.user.id);
    const no_leidas = notificaciones.filter((n) => !n.leida).length;
    return res.json({ notificaciones, no_leidas });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/fidelidad/notificaciones/leer-todas
router.patch('/notificaciones/leer-todas', async (req, res, next) => {
  try {
    const data = await fidelidadService.marcarNotificacionesLeidas({
      clienteId: req.user.id,
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/fidelidad/notificaciones/:id/leer
router.patch('/notificaciones/:id/leer', async (req, res, next) => {
  try {
    const data = await fidelidadService.marcarNotificacionesLeidas({
      clienteId: req.user.id,
      notificacionId: Number(req.params.id),
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

// Rutas EXCLUSIVAS para el rol ADMINISTRADOR (ADMIN)
router.get('/clientes', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const clientes = await fidelidadService.listClientesFidelidad({
      search: req.query.q || '',
      sedeId: req.query.sede_id ? Number(req.query.sede_id) : null,
    });
    return res.json({ clientes });
  } catch (err) {
    return next(err);
  }
});

router.get('/clientes/:clienteId', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const data = await fidelidadService.getProgresoCliente(Number(req.params.clienteId), {
      sedeId: req.query.sede_id ? Number(req.query.sede_id) : null,
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

// POST /api/fidelidad/marcar — BLOQUEADO para ASISTENTE, ESTILISTA y CLIENTE
router.post('/marcar', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const data = await fidelidadService.marcarSello({
      adminId: req.user.id,
      clienteId: Number(req.body.cliente_id),
      citaId: req.body.cita_id ? Number(req.body.cita_id) : null,
      sedeId: req.body.sede_id ? Number(req.body.sede_id) : null,
      cantidad: req.body.cantidad ? Number(req.body.cantidad) : 1,
      nota: req.body.nota || '',
    });
    return res.status(201).json(data);
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/fidelidad/movimientos/:movimientoId — Eliminar una marcación específica (Solo ADMIN)
router.delete('/movimientos/:movimientoId', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const data = await fidelidadService.eliminarMarcacion({
      adminId: req.user.id,
      movimientoId: Number(req.params.movimientoId),
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/fidelidad/citas/:citaId/marcacion — Eliminar marcación asociada a una cita (Solo ADMIN)
router.delete('/citas/:citaId/marcacion', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const data = await fidelidadService.eliminarMarcacion({
      adminId: req.user.id,
      citaId: Number(req.params.citaId),
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/fidelidad/clientes/:clienteId/ultima-marcacion?sede_id=1 — Quitar última marcación en sede (Solo ADMIN)
router.delete('/clientes/:clienteId/ultima-marcacion', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const sedeRaw = req.query.sede_id ?? req.body?.sede_id ?? null;
    const data = await fidelidadService.eliminarMarcacion({
      adminId: req.user.id,
      clienteId: Number(req.params.clienteId),
      sedeId: sedeRaw ? Number(sedeRaw) : null,
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

// POST /api/fidelidad/canjear — BLOQUEADO para ASISTENTE, ESTILISTA y CLIENTE
router.post('/canjear', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const data = await fidelidadService.canjearRecompensa({
      adminId: req.user.id,
      clienteId: Number(req.body.cliente_id),
      sedeId: req.body.sede_id ? Number(req.body.sede_id) : null,
      cantidad: req.body.cantidad ? Number(req.body.cantidad) : null,
      nota: req.body.nota || '',
      mensajeNotificacion: req.body.mensaje_notificacion || req.body.mensaje || '',
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/fidelidad/meta — BLOQUEADO para no-ADMIN
router.patch('/meta', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const data = await fidelidadService.actualizarMeta({
      clienteId: Number(req.body.cliente_id),
      sedeId: req.body.sede_id ? Number(req.body.sede_id) : null,
      metaSellos: Number(req.body.meta_sellos),
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
