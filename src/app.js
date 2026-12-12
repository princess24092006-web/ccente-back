require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const { testConnection } = require('./config/db');
const { UPLOADS_ROOT } = require('./config/uploads');

const authRoutes = require('./routes/auth.routes');
const catalogoRoutes = require('./routes/catalogo.routes');
const citasRoutes = require('./routes/citas.routes');
const adminRoutes = require('./routes/admin.routes');
const fidelidadRoutes = require('./modules/fidelidad/fidelidad.routes');
const ecommerceRoutes = require('./modules/ecommerce/ecommerce.routes');
const profileRoutes = require('./modules/profile/profile.routes');

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.set('trust proxy', 1);

function buildCorsOptions() {
  const rawOrigins = (process.env.CORS_ORIGIN || '').toString().trim();
  if (!rawOrigins || rawOrigins === '*') {
    return {
      origin: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Client-Platform'],
      optionsSuccessStatus: 204,
    };
  }
  const allowList = rawOrigins
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  return {
    origin(origin, callback) {
      // Permitir peticiones sin cabecera Origin (app móvil Android/iOS, curl, health checks)
      if (!origin) return callback(null, true);
      const normalized = origin.replace(/\/+$/, '');
      if (allowList.includes(normalized)) {
        return callback(null, true);
      }
      if (
        process.env.NODE_ENV !== 'production' &&
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)
      ) {
        return callback(null, true);
      }
      return callback(new Error(`Origen CORS no permitido: ${origin}`));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Client-Platform'],
    optionsSuccessStatus: 204,
  };
}

app.use(cors(buildCorsOptions()));
app.use(express.json({ limit: '5mb' }));
app.use('/uploads', express.static(UPLOADS_ROOT));

const localAssetsDir = path.join(__dirname, '..', 'assets');
if (fs.existsSync(localAssetsDir)) {
  app.use('/assets', express.static(localAssetsDir));
}

app.get('/brand/logo', (_req, res) => {
  const candidates = [
    path.join(UPLOADS_ROOT, 'brand', 'logo_ccente.png'),
    path.join(__dirname, '..', 'assets', 'logo_ccente.png'),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    return res.status(404).json({ error: 'Logo aún no cargado.' });
  }
  return res.sendFile(found);
});

app.get('/', (_req, res) => {
  res.json({
    app: 'CCente Salon Spa API',
    status: 'online',
    endpoints: [
      '/api/health',
      '/api/auth',
      '/api/profile',
      '/api/usuarios/perfil',
      '/api/catalogo',
      '/api/citas',
      '/api/admin',
      '/api/fidelidad',
      '/api/ecommerce',
    ],
  });
});

app.get('/api/health', async (_req, res) => {
  try {
    const dbInfo = await testConnection();
    return res.json({ ok: true, db: dbInfo.db, timestamp: dbInfo.now });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/usuarios/perfil', profileRoutes);
app.use('/api/catalogo', catalogoRoutes);
app.use('/api/citas', citasRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/fidelidad', fidelidadRoutes);
app.use('/api/ecommerce', ecommerceRoutes);

app.use((_req, res) => {
  res.status(404).json({ error: 'Ruta no encontrada.' });
});

app.use((err, _req, res, _next) => {
  console.error('[API Error]', err);
  res.status(err.status || 500).json({
    error: err.message || 'Error interno del servidor.',
  });
});

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CCente Salon Spa API escuchando en http://0.0.0.0:${PORT}`);
  });
}

module.exports = app;
