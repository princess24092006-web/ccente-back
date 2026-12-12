const express = require('express');
const { optionalAuth } = require('../../middleware/auth.middleware');
const { isStaffManagerRole } = require('../../utils/roles');
const catalogoService = require('./catalogo.service');
const contenidoService = require('./contenido.service');

const router = express.Router();

// GET /api/catalogo/sedes
router.get('/sedes', async (_req, res, next) => {
  try {
    const sedes = await catalogoService.listSedes();
    return res.json({ sedes });
  } catch (err) {
    return next(err);
  }
});

// GET /api/catalogo/servicios?sede_id=1&categoria=...
router.get('/servicios', optionalAuth, async (req, res, next) => {
  try {
    const isStaff = req.user && isStaffManagerRole(req.user.rol);
    const servicios = await catalogoService.listServicios({
      sedeId: req.query.sede_id ? Number(req.query.sede_id) : null,
      categoria: req.query.categoria || null,
      incluirInactivos: isStaff && req.query.incluir_inactivos === 'true',
    });
    return res.json({ servicios });
  } catch (err) {
    return next(err);
  }
});

// GET /api/catalogo/promociones?sede_id=1
router.get('/promociones', optionalAuth, async (req, res, next) => {
  try {
    const isStaff = req.user && isStaffManagerRole(req.user.rol);
    const promociones = await catalogoService.listPromociones({
      sedeId: req.query.sede_id ? Number(req.query.sede_id) : null,
      sedeNombre: req.query.sede || null,
      incluirInactivas: isStaff && req.query.incluir_inactivas === 'true',
    });
    return res.json({ promociones });
  } catch (err) {
    return next(err);
  }
});

// GET /api/catalogo/estilistas?sede_id=1
router.get('/estilistas', async (req, res, next) => {
  try {
    const estilistas = await catalogoService.listEstilistas({
      sedeId: req.query.sede_id ? Number(req.query.sede_id) : null,
    });
    return res.json({ estilistas });
  } catch (err) {
    return next(err);
  }
});

// GET /api/catalogo/productos (compatibilidad con futuro módulo E-commerce)
router.get('/productos', async (req, res, next) => {
  try {
    const productos = await catalogoService.listProductos({
      categoria: req.query.categoria,
      onlyInStock: req.query.en_stock === 'true',
    });
    return res.json({ productos });
  } catch (err) {
    return next(err);
  }
});

// GET /api/catalogo/contenido (textos y referencia WhatsApp editables desde Admin Web)
router.get('/contenido', async (_req, res, next) => {
  try {
    const contenido = await contenidoService.getContenido();
    return res.json({ contenido });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
