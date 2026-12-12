const { query } = require('../../config/db');
const { hasTable } = require('../../utils/dbHelpers');

/**
 * Servicio base del futuro módulo E-commerce capilar.
 * Mantiene compatibilidad con GET /api/catalogo/productos y prepara
 * la extensión modular para carrito, stock por sede y órdenes.
 */
async function listProductos({ categoria, onlyInStock = false } = {}) {
  const tableExists = await hasTable('productos');
  if (!tableExists) {
    return [];
  }

  const conditions = [];
  const params = [];

  if (categoria && categoria !== 'Todas') {
    params.push(categoria.trim());
    conditions.push(`LOWER(categoria) = LOWER($${params.length})`);
  }
  if (onlyInStock) {
    conditions.push('COALESCE(stock, 0) > 0');
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT id,
            nombre,
            categoria,
            COALESCE(descripcion, '') AS descripcion,
            precio::float AS precio,
            COALESCE(stock, 0)::int AS stock,
            imagen_url
       FROM productos
       ${whereClause}
      ORDER BY nombre ASC`,
    params
  );
  return rows;
}

async function getProductoById(id) {
  const tableExists = await hasTable('productos');
  if (!tableExists) return null;

  const { rows } = await query(
    `SELECT id,
            nombre,
            categoria,
            COALESCE(descripcion, '') AS descripcion,
            precio::float AS precio,
            COALESCE(stock, 0)::int AS stock,
            imagen_url
       FROM productos
      WHERE id = $1
      LIMIT 1`,
    [Number(id)]
  );
  return rows[0] || null;
}

module.exports = {
  listProductos,
  getProductoById,
};
