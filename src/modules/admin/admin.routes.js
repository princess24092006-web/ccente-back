const express = require('express');
const { verifyAuth, requireRole } = require('../../middleware/auth.middleware');
const adminService = require('./admin.service');
const citasService = require('../citas/citas.service');
const contenidoService = require('../catalogo/contenido.service');
const { uploadServicioImagenMiddleware } = require('./servicioUpload');
const { uploadPromoImagenMiddleware } = require('./promoUpload');
const { uploadAvatarMiddleware } = require('../profile/avatarUpload');

const router = express.Router();

// Todas las rutas de /api/admin requieren token válido, rol ADMIN y origen no-móvil
router.use(verifyAuth, requireRole('ADMIN'), (req, res, next) => {
  const platform = (req.headers['x-client-platform'] || '').toString().trim().toLowerCase();
  if (platform === 'mobile' || platform === 'apk' || platform === 'android' || platform === 'ios') {
    return res.status(403).json({
      error: 'El dashboard administrativo se gestiona exclusivamente desde la versión web.',
    });
  }
  return next();
});

// GET /api/admin/resumen?fecha=YYYY-MM-DD&sede_id=1
router.get('/resumen', async (req, res, next) => {
  try {
    const resumen = await adminService.getResumen({
      fecha: req.query.fecha || null,
      sedeId: req.query.sede_id ? Number(req.query.sede_id) : null,
    });
    return res.json({ resumen });
  } catch (err) {
    return next(err);
  }
});

// ================= SEDES =================
router.get('/sedes', async (_req, res, next) => {
  try {
    const sedes = await adminService.listSedesAdmin();
    return res.json({ sedes });
  } catch (err) {
    return next(err);
  }
});

router.put('/sedes/:id', async (req, res, next) => {
  try {
    const sede = await adminService.updateSede(Number(req.params.id), req.body);
    return res.json({ sede });
  } catch (err) {
    return next(err);
  }
});

// ================= SERVICIOS CAPILARES Y DURACIÓN POR SEDE =================
router.get('/servicios', async (req, res, next) => {
  try {
    const servicios = await adminService.listServiciosAdmin({
      sedeId: req.query.sede_id ? Number(req.query.sede_id) : null,
    });
    return res.json({ servicios });
  } catch (err) {
    return next(err);
  }
});

router.post('/servicios', uploadServicioImagenMiddleware, async (req, res, next) => {
  try {
    const servicio = await adminService.createServicio(req.body, req.file || null);
    return res.status(201).json({ servicio });
  } catch (err) {
    return next(err);
  }
});

router.put('/servicios/:id', uploadServicioImagenMiddleware, async (req, res, next) => {
  try {
    const servicio = await adminService.updateServicio(
      Number(req.params.id),
      req.body,
      req.file || null
    );
    return res.json({ servicio });
  } catch (err) {
    return next(err);
  }
});

router.put('/servicios/:id/sedes', async (req, res, next) => {
  try {
    const servicio = await adminService.updateServicioSedesBulk(
      Number(req.params.id),
      req.body.sedes_config
    );
    return res.json({ servicio });
  } catch (err) {
    return next(err);
  }
});

router.put('/servicios/:id/sedes/:sedeId', async (req, res, next) => {
  try {
    const servicio = await adminService.updateServicioSede(
      Number(req.params.id),
      Number(req.params.sedeId),
      req.body
    );
    return res.json({ servicio });
  } catch (err) {
    return next(err);
  }
});

router.delete('/servicios/:id', async (req, res, next) => {
  try {
    const result = await adminService.deleteServicio(Number(req.params.id));
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.patch('/servicios/:id/estado', async (req, res, next) => {
  try {
    const servicio = await adminService.toggleServicioEstado(
      Number(req.params.id),
      req.body.estado ?? req.body.activo
    );
    return res.json({ servicio });
  } catch (err) {
    return next(err);
  }
});

// ================= CITAS Y ESTADOS (ADMIN) =================
router.get('/citas', async (req, res, next) => {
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

router.post('/citas', async (req, res, next) => {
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

router.patch('/citas/:id/estado', async (req, res, next) => {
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

router.patch('/citas/:id/asignar', async (req, res, next) => {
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

router.delete('/citas/:id', async (req, res, next) => {
  try {
    const cita = await citasService.actualizarEstado({
      citaId: Number(req.params.id),
      nuevoEstadoRaw: 'CANCELADA',
      user: req.user,
    });
    return res.json({ message: 'Cita cancelada.', cita });
  } catch (err) {
    return next(err);
  }
});

// ================= PROMOCIONES POR SEDE CRUD =================
router.get('/promociones', async (req, res, next) => {
  try {
    const promociones = await adminService.listPromocionesAdmin({
      sedeId: req.query.sede_id ? Number(req.query.sede_id) : null,
    });
    return res.json({ promociones });
  } catch (err) {
    return next(err);
  }
});

router.post('/promociones', uploadPromoImagenMiddleware, async (req, res, next) => {
  try {
    const promocion = await adminService.createPromocion(req.body, req.file || null);
    return res.status(201).json({ promocion });
  } catch (err) {
    return next(err);
  }
});

router.put('/promociones/:id', uploadPromoImagenMiddleware, async (req, res, next) => {
  try {
    const promocion = await adminService.updatePromocion(
      Number(req.params.id),
      req.body,
      req.file || null
    );
    return res.json({ promocion });
  } catch (err) {
    return next(err);
  }
});

router.delete('/promociones/:id', async (req, res, next) => {
  try {
    const result = await adminService.deletePromocion(Number(req.params.id));
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.patch('/promociones/:id/estado', async (req, res, next) => {
  try {
    const promocion = await adminService.togglePromocionEstado(
      Number(req.params.id),
      req.body
    );
    return res.json({ promocion });
  } catch (err) {
    return next(err);
  }
});

// ================= CONTENIDO EDITABLE DEL SALÓN =================
router.get('/contenido', async (_req, res, next) => {
  try {
    const contenido = await contenidoService.getContenido();
    return res.json({ contenido });
  } catch (err) {
    return next(err);
  }
});

router.put('/contenido', async (req, res, next) => {
  try {
    const contenido = await contenidoService.updateContenido(req.body);
    return res.json({ contenido });
  } catch (err) {
    return next(err);
  }
});

// ================= PERSONAL Y USUARIOS CRUD =================
router.get('/clientes', async (req, res, next) => {
  try {
    const data = await adminService.listClientesAdmin({
      sedeId: req.query.sede_id ? Number(req.query.sede_id) : null,
      filtro: req.query.filtro || null,
      search: req.query.q || '',
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

router.get('/usuarios', async (req, res, next) => {
  try {
    const usuarios = await adminService.listUsuarios({
      rol: req.query.rol || null,
      sedeId: req.query.sede_id ? Number(req.query.sede_id) : null,
    });
    return res.json({ usuarios });
  } catch (err) {
    return next(err);
  }
});

router.post('/usuarios', uploadAvatarMiddleware, async (req, res, next) => {
  try {
    const usuario = await adminService.createUsuario(req.body, req.file || null);
    return res.status(201).json({ usuario });
  } catch (err) {
    return next(err);
  }
});

router.put('/usuarios/:id', uploadAvatarMiddleware, async (req, res, next) => {
  try {
    const usuario = await adminService.updateUsuario(
      Number(req.params.id),
      req.body,
      req.file || null
    );
    return res.json({ usuario });
  } catch (err) {
    return next(err);
  }
});

router.patch('/usuarios/:id/password', async (req, res, next) => {
  try {
    const result = await adminService.changeUsuarioPassword(Number(req.params.id), req.body);
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.delete('/usuarios/:id', async (req, res, next) => {
  try {
    const result = await adminService.deleteUsuario(Number(req.params.id), req.user.id);
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
