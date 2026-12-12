const { query } = require('../../config/db');

const DEFAULT_CONTENIDO = Object.freeze({
  whatsapp_numero: '51952374069',
  whatsapp_display: '952374069',
  titulo_cartelera: 'Especialistas en Alisados de Seda y Cuidado Capilar Orgánico',
  subtitulo_cartelera: 'Servicios exclusivos para cabello en Centro y El Tambo · 0% Formol',
  horario_atencion: 'Lunes a Domingo · 09:00 AM a 09:00 PM',
  mensaje_asesoria:
    'Realiza un diagnóstico capilar gratuito con nuestras estilistas certificadas en Huancayo.',
  nota_bioseguridad:
    'Protocolos certificados y fórmulas sin formol en Sede Centro y Sede El Tambo.',
});

let _ensuredTable = false;

async function ensureContenidoTable() {
  if (_ensuredTable) return;
  await query(`
    CREATE TABLE IF NOT EXISTS contenido_salon (
      clave VARCHAR(80) PRIMARY KEY,
      valor TEXT NOT NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);
  for (const [clave, valor] of Object.entries(DEFAULT_CONTENIDO)) {
    await query(
      `INSERT INTO contenido_salon (clave, valor)
       VALUES ($1, $2)
       ON CONFLICT (clave) DO NOTHING`,
      [clave, valor]
    );
  }
  _ensuredTable = true;
}

function normalizeWhatsappNumber(raw) {
  const digits = (raw || '').toString().replace(/\D/g, '');
  if (!digits) return '51952374069';
  if (digits.length === 9 && digits.startsWith('9')) return `51${digits}`;
  return digits;
}

function formatWhatsappDisplay(raw) {
  const full = normalizeWhatsappNumber(raw);
  if (full.startsWith('51') && full.length === 11) {
    return full.slice(2);
  }
  return full;
}

async function getContenido() {
  await ensureContenidoTable();
  const { rows } = await query('SELECT clave, valor FROM contenido_salon ORDER BY clave ASC');
  const contenido = { ...DEFAULT_CONTENIDO };
  for (const r of rows) {
    if (r.clave in contenido) {
      contenido[r.clave] = r.valor;
    }
  }
  contenido.whatsapp_numero = normalizeWhatsappNumber(contenido.whatsapp_numero);
  contenido.whatsapp_display = formatWhatsappDisplay(
    contenido.whatsapp_display || contenido.whatsapp_numero
  );
  return contenido;
}

async function updateContenido(payload = {}) {
  await ensureContenidoTable();
  const updates = {};

  if (payload.whatsapp_numero !== undefined || payload.whatsapp_display !== undefined) {
    const rawWa = payload.whatsapp_numero ?? payload.whatsapp_display;
    const normalized = normalizeWhatsappNumber(rawWa);
    updates.whatsapp_numero = normalized;
    updates.whatsapp_display = formatWhatsappDisplay(normalized);
  }

  for (const key of [
    'titulo_cartelera',
    'subtitulo_cartelera',
    'horario_atencion',
    'mensaje_asesoria',
    'nota_bioseguridad',
  ]) {
    if (payload[key] !== undefined) {
      const val = payload[key].toString().trim();
      if (val) updates[key] = val;
    }
  }

  for (const [clave, valor] of Object.entries(updates)) {
    await query(
      `INSERT INTO contenido_salon (clave, valor, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (clave)
       DO UPDATE SET valor = EXCLUDED.valor, updated_at = NOW()`,
      [clave, valor]
    );
  }

  return getContenido();
}

module.exports = {
  DEFAULT_CONTENIDO,
  getContenido,
  updateContenido,
  normalizeWhatsappNumber,
  formatWhatsappDisplay,
};
