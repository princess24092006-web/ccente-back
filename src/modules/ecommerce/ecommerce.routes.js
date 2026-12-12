const express = require('express');
const ecommerceService = require('./ecommerce.service');

const router = express.Router();

// GET /api/ecommerce/status
router.get('/status', (_req, res) => {
  res.json({
    module: 'ecommerce',
    ready: true,
    features: ['catalogo_productos'],
    planned: ['carrito', 'ordenes', 'inventario_por_sede'],
  });
});

// GET /api/ecommerce/productos
router.get('/productos', async (req, res, next) => {
  try {
    const productos = await ecommerceService.listProductos({
      categoria: req.query.categoria,
      onlyInStock: req.query.en_stock === 'true',
    });
    return res.json({ productos });
  } catch (err) {
    return next(err);
  }
});

// GET /api/ecommerce/productos/:id
router.get('/productos/:id', async (req, res, next) => {
  try {
    const producto = await ecommerceService.getProductoById(req.params.id);
    if (!producto) {
      return res.status(404).json({ error: 'Producto no encontrado.' });
    }
    return res.json({ producto });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
