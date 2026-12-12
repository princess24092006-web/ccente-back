const express = require('express');
const { verifyAuth } = require('../../middleware/auth.middleware');
const citasService = require('./citas.service');

const router = express.Router();

// GET /api/citas/disponibilidad?sede_id=1&fecha=2026-12-01&servicio_id=2&estilista_id=3
router.get('/disponibilidad', async (req, res, next) => {
  try {
    const result = await citasService.getDisponibilidad({
      sedeId: Number(req.query.sede_id),
      fecha: (req.query.fecha || '').toString().trim(),
      servicioId: req.query.servicio_id ? Number(req.query.servicio_id) : null,
      estilistaId: req.query.estilista_id ? Number(req.query.estilista_id) : null,
      duracionMinParam: req.query.duracion_min,
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

// POST /api/citas (Cálculo dinámico, capacidad por sede y bloqueo anti-cruce HTTP 409)
router.post('/', verifyAuth, async (req, res, next) => {
  try {
    const cita = await citasService.crearCita({
      user: req.user,
      payload: req.body,
    });
    return res.status(201).json({ cita });
  } catch (err) {
    return next(err);
  }
});

// GET /api/citas/mis-citas
router.get('/mis-citas', verifyAuth, async (req, res, next) => {
  try {
    const citas = await citasService.listMisCitas(req.user.id);
    return res.json({ citas });
  } catch (err) {
    return next(err);
  }
});

// GET /api/citas/estilista?fecha=2026-12-01
router.get('/estilista', verifyAuth, async (req, res, next) => {
  try {
    const citas = await citasService.listCitasEstilista({
      user: req.user,
      estilistaIdParam: req.query.estilista_id,
      fecha: req.query.fecha,
    });
    return res.json({ citas });
  } catch (err) {
    return next(err);
  }
});

// GET /api/citas (Agenda global para ASISTENTE y ADMIN)
router.get('/', verifyAuth, async (req, res, next) => {
  try {
    const citas = await citasService.listCitasGlobal({
      user: req.user,
      fecha: req.query.fecha,
      sedeId: req.query.sede_id,
      estilistaId: req.query.estilista_id,
      sinAsignar: req.query.sin_asignar,
      estado: req.query.estado,
    });
    return res.json({ citas });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/citas/:id/estado
router.patch('/:id/estado', verifyAuth, async (req, res, next) => {
  try {
    const cita = await citasService.actualizarEstado({
      citaId: Number(req.params.id),
      nuevoEstadoRaw: req.body.estado,
      user: req.user,
    });
    return res.json({ cita });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/citas/:id/asignar
router.patch('/:id/asignar', verifyAuth, async (req, res, next) => {
  try {
    const cita = await citasService.asignarEstilista({
      citaId: Number(req.params.id),
      estilistaId: req.body.estilista_id ? Number(req.body.estilista_id) : null,
      user: req.user,
    });
    return res.json({ cita });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
