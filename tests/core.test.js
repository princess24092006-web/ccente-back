const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');

const { normalizeRole, isAdminRole, isStaffManagerRole, isValidRole } = require('../src/utils/roles');
const { requireRole } = require('../src/middleware/auth.middleware');
const {
  timeStrToMinutes,
  minutesToTimeStr,
  getLimaNowParts,
  isValidIsoDate,
} = require('../src/utils/time');
const { checkIntervalAvailability } = require('../src/modules/citas/citas.service');
const authRoutes = require('../src/routes/auth.routes');
const profileRoutes = require('../src/modules/profile/profile.routes');
const contenidoService = require('../src/modules/catalogo/contenido.service');
const servicioUpload = require('../src/modules/admin/servicioUpload');
const promoUpload = require('../src/modules/admin/promoUpload');
const {
  evaluatePasswordStrength,
  assertPasswordMeetsStandards,
} = require('../src/utils/passwordStrength');

test('normalizeRole mapea ADMINISTRADOR y ADMINISTRADORA a ADMIN', () => {
  assert.equal(normalizeRole('ADMINISTRADOR'), 'ADMIN');
  assert.equal(normalizeRole('administradora'), 'ADMIN');
  assert.equal(normalizeRole('ADMIN'), 'ADMIN');
  assert.equal(normalizeRole('CLIENTA'), 'CLIENTE');
  assert.equal(isAdminRole('ADMINISTRADOR'), true);
  assert.equal(isAdminRole('ASISTENTE'), false);
  assert.equal(isStaffManagerRole('ASISTENTE'), true);
  assert.equal(isValidRole('ESTILISTA'), true);
});

test('requireRole("ADMIN") bloquea ASISTENTE, ESTILISTA y CLIENTE con HTTP 403', () => {
  const mw = requireRole('ADMIN');

  for (const rol of ['ASISTENTE', 'ESTILISTA', 'CLIENTE']) {
    let statusCode = null;
    let payload = null;
    let nextCalled = false;
    const req = { user: { id: 1, rol } };
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(body) {
        payload = body;
        return this;
      },
    };
    mw(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(statusCode, 403);
    assert.ok(payload.error.includes('ADMIN'));
  }

  let adminNext = false;
  mw({ user: { id: 9, rol: 'ADMINISTRADOR' } }, {}, () => {
    adminNext = true;
  });
  assert.equal(adminNext, true);
});

test('utilidades horarias America/Lima y validación de fechas', () => {
  assert.equal(timeStrToMinutes('09:30'), 570);
  assert.equal(minutesToTimeStr(570), '09:30');
  assert.equal(isValidIsoDate('2026-12-08'), true);
  assert.equal(isValidIsoDate('2026-02-30'), false);

  // 2026-12-08T18:00:00Z corresponde a 13:00 en Lima (GMT-5)
  const lima = getLimaNowParts(new Date('2026-12-08T18:00:00.000Z'));
  assert.equal(lima.dateIso, '2026-12-08');
  assert.equal(lima.timeStr, '13:00');
});

test('checkIntervalAvailability soporta múltiples estilistas, walk-in sin asignar y cruces multi-sede', () => {
  const estilistasCentro = [
    { id: 10, nombre_completo: 'Ana', sede_id: 1 },
    { id: 11, nombre_completo: 'Bea', sede_id: 1 },
  ];

  // Escenario 1: Ana tiene cita 10:00-11:00 en Sede 1.
  // Bea sigue libre y "Cualquiera disponible" (null) también debe permitir 1 cupo más.
  const citas1 = [
    { id: 1, sede_id: 1, estilista_id: 10, inicio: 600, fin: 660, hora_inicio: '10:00', hora_fin: '11:00' },
  ];
  assert.equal(
    checkIntervalAvailability({
      sedeId: 1,
      startMin: 600,
      endMin: 660,
      estilistaId: 10,
      estilistasSede: estilistasCentro,
      citasFecha: citas1,
    }).available,
    false
  );
  assert.equal(
    checkIntervalAvailability({
      sedeId: 1,
      startMin: 600,
      endMin: 660,
      estilistaId: 11,
      estilistasSede: estilistasCentro,
      citasFecha: citas1,
    }).available,
    true
  );
  assert.equal(
    checkIntervalAvailability({
      sedeId: 1,
      startMin: 600,
      endMin: 660,
      estilistaId: null,
      estilistasSede: estilistasCentro,
      citasFecha: citas1,
    }).available,
    true
  );

  // Escenario 2: Hay 1 cita de Ana (10:00-11:00) y 1 walk-in sin estilista (10:00-11:00).
  // Ya están ocupados los 2 cupos de Sede 1, así que ni Bea ni otro walk-in pueden agendar a esa hora.
  const citas2 = [
    ...citas1,
    { id: 2, sede_id: 1, estilista_id: null, inicio: 600, fin: 660, hora_inicio: '10:00', hora_fin: '11:00' },
  ];
  assert.equal(
    checkIntervalAvailability({
      sedeId: 1,
      startMin: 600,
      endMin: 660,
      estilistaId: 11,
      estilistasSede: estilistasCentro,
      citasFecha: citas2,
    }).available,
    false
  );
  assert.equal(
    checkIntervalAvailability({
      sedeId: 1,
      startMin: 600,
      endMin: 660,
      estilistaId: null,
      estilistasSede: estilistasCentro,
      citasFecha: citas2,
    }).available,
    false
  );

  // Escenario 3: Cita back-to-back 11:00-12:00 sin solapamiento debe estar disponible.
  assert.equal(
    checkIntervalAvailability({
      sedeId: 1,
      startMin: 660,
      endMin: 720,
      estilistaId: 10,
      estilistasSede: estilistasCentro,
      citasFecha: citas2,
    }).available,
    true
  );
});

test('reglas de autenticación: Google exclusivo CLIENTE y ADMIN bloqueado en móvil/APK', () => {
  assert.equal(authRoutes.isGoogleAllowedForRole('CLIENTE'), true);
  assert.equal(authRoutes.isGoogleAllowedForRole('CLIENTA'), true);
  assert.equal(authRoutes.isGoogleAllowedForRole('ESTILISTA'), false);
  assert.equal(authRoutes.isGoogleAllowedForRole('ASISTENTE'), false);
  assert.equal(authRoutes.isGoogleAllowedForRole('ADMIN'), false);

  assert.equal(authRoutes.isAdminBlockedOnClientPlatform('ADMIN', 'mobile'), true);
  assert.equal(authRoutes.isAdminBlockedOnClientPlatform('ADMINISTRADOR', 'mobile'), true);
  assert.equal(authRoutes.isAdminBlockedOnClientPlatform('ADMIN', 'web'), false);
  assert.equal(authRoutes.isAdminBlockedOnClientPlatform('ESTILISTA', 'mobile'), false);
  assert.equal(authRoutes.isAdminBlockedOnClientPlatform('ASISTENTE', 'mobile'), false);
  assert.equal(authRoutes.isAdminBlockedOnClientPlatform('CLIENTE', 'mobile'), false);
});

test('verifyGoogleIdToken verifica audience Web Client ID y extrae datos de clienta', async () => {
  let receivedAudience = null;
  const mockVerifier = {
    async verifyIdToken({ idToken, audience }) {
      receivedAudience = audience;
      assert.equal(idToken, 'fake-token-123');
      return {
        getPayload() {
          return {
            sub: 'google-sub-999',
            email: 'Lucia.Gomez@Gmail.com',
            email_verified: true,
            name: 'Lucía Gómez',
            picture: 'https://example.com/avatar.jpg',
          };
        },
      };
    },
  };

  const verified = await authRoutes.verifyGoogleIdToken('fake-token-123', mockVerifier);
  assert.equal(receivedAudience, authRoutes.GOOGLE_WEB_CLIENT_ID);
  assert.equal(
    authRoutes.GOOGLE_WEB_CLIENT_ID,
    '398878764390-7m7ip792finecifqq25nep2gg7gkp61c.apps.googleusercontent.com'
  );
  assert.equal(verified.email, 'lucia.gomez@gmail.com');
  assert.equal(verified.nombreCompleto, 'Lucía Gómez');
  assert.equal(verified.googleId, 'google-sub-999');
  assert.equal(verified.avatarUrl, 'https://example.com/avatar.jpg');

  await assert.rejects(
    () =>
      authRoutes.verifyGoogleIdToken('unverified-token', {
        async verifyIdToken() {
          return {
            getPayload: () => ({
              sub: '123',
              email: 'test@gmail.com',
              email_verified: false,
            }),
          };
        },
      }),
    /no está verificado/
  );
});

test('profileRoutes configura directorio avatars y tipos MIME permitidos', () => {
  const fs = require('node:fs');
  assert.ok(fs.existsSync(profileRoutes.AVATARS_DIR));
  assert.equal(profileRoutes.ALLOWED_MIME_TYPES.has('image/jpeg'), true);
  assert.equal(profileRoutes.ALLOWED_MIME_TYPES.has('image/png'), true);
  assert.equal(profileRoutes.ALLOWED_MIME_TYPES.has('image/webp'), true);
  assert.equal(profileRoutes.ALLOWED_MIME_TYPES.has('application/pdf'), false);
  assert.equal(profileRoutes.ALLOWED_EXTS.has('.jpg'), true);
  assert.equal(profileRoutes.ALLOWED_EXTS.has('.exe'), false);
});

test('contenidoService normaliza WhatsApp 952374069 <-> 51952374069', () => {
  assert.equal(contenidoService.DEFAULT_CONTENIDO.whatsapp_numero, '51952374069');
  assert.equal(contenidoService.DEFAULT_CONTENIDO.whatsapp_display, '952374069');
  assert.equal(contenidoService.normalizeWhatsappNumber('952374069'), '51952374069');
  assert.equal(contenidoService.formatWhatsappDisplay('51952374069'), '952374069');
});

test('servicioUpload configura directorio servicios y tipos PNG/JPG/WebP', () => {
  const fs = require('node:fs');
  assert.ok(fs.existsSync(servicioUpload.SERVICIOS_DIR));
  assert.equal(servicioUpload.ALLOWED_MIME_TYPES.has('image/png'), true);
  assert.equal(servicioUpload.ALLOWED_MIME_TYPES.has('image/jpeg'), true);
  assert.equal(servicioUpload.ALLOWED_MIME_TYPES.has('image/webp'), true);
  assert.equal(servicioUpload.ALLOWED_MIME_TYPES.has('image/gif'), false);
  assert.equal(servicioUpload.ALLOWED_EXTS.has('.png'), true);
  assert.equal(servicioUpload.ALLOWED_EXTS.has('.jpg'), true);
  assert.equal(servicioUpload.ALLOWED_EXTS.has('.webp'), true);
});

test('promoUpload configura directorio promociones y tipos PNG/JPG/WebP', () => {
  const fs = require('node:fs');
  assert.ok(fs.existsSync(promoUpload.PROMOS_DIR));
  assert.equal(promoUpload.ALLOWED_MIME_TYPES.has('image/png'), true);
  assert.equal(promoUpload.ALLOWED_MIME_TYPES.has('image/jpeg'), true);
  assert.equal(promoUpload.ALLOWED_MIME_TYPES.has('image/webp'), true);
  assert.equal(promoUpload.ALLOWED_MIME_TYPES.has('image/gif'), false);
});

test('passwordStrength evalúa Baja, Media y Alta y exige estándares completos', () => {
  const baja = evaluatePasswordStrength('abc12');
  assert.equal(baja.label, 'Baja');
  assert.equal(baja.meetsStandards, false);
  assert.throws(() => assertPasswordMeetsStandards('abc12'), /Baja/);

  const media = evaluatePasswordStrength('Abcdef12');
  assert.equal(media.label, 'Media');
  assert.equal(media.meetsStandards, false);
  assert.throws(() => assertPasswordMeetsStandards('Abcdef12'), /Media/);

  const alta = evaluatePasswordStrength('Ccente#2026');
  assert.equal(alta.label, 'Alta');
  assert.equal(alta.meetsStandards, true);
  assert.doesNotThrow(() => assertPasswordMeetsStandards('Ccente#2026'));
});

test('fidelidadRoutes protege rutas de marcación, eliminación y canje exclusivamente para ADMIN', () => {
  const fidelidadRoutes = require('../src/modules/fidelidad/fidelidad.routes');
  const routeLayers = fidelidadRoutes.stack.filter((layer) => layer.route);
  const expectedAdminRoutes = [
    { path: '/clientes', method: 'get' },
    { path: '/clientes/:clienteId', method: 'get' },
    { path: '/marcar', method: 'post' },
    { path: '/movimientos/:movimientoId', method: 'delete' },
    { path: '/citas/:citaId/marcacion', method: 'delete' },
    { path: '/clientes/:clienteId/ultima-marcacion', method: 'delete' },
    { path: '/canjear', method: 'post' },
    { path: '/meta', method: 'patch' },
  ];

  for (const exp of expectedAdminRoutes) {
    const found = routeLayers.find(
      (l) => l.route.path === exp.path && l.route.methods[exp.method]
    );
    assert.ok(found, `Falta ruta ${exp.method.toUpperCase()} ${exp.path}`);
    // Debe tener más de 1 handler (requireRole('ADMIN') + controlador)
    assert.ok(
      found.route.stack.length >= 2,
      `La ruta ${exp.method.toUpperCase()} ${exp.path} debe exigir requireRole('ADMIN')`
    );
  }
});

test('adminRoutes expone GET /clientes para listar clientes registrados y recientes', () => {
  const adminRoutes = require('../src/modules/admin/admin.routes');
  const routeLayers = adminRoutes.stack.filter((layer) => layer.route);
  const found = routeLayers.find(
    (l) => l.route.path === '/clientes' && l.route.methods.get
  );
  assert.ok(found, 'Falta ruta GET /clientes en admin.routes.js');
});

test('fidelidad usa 5 sellos por defecto, mensaje de canje y expone notificaciones de clienta', () => {
  const fidelidadService = require('../src/modules/fidelidad/fidelidad.service');
  const fidelidadRoutes = require('../src/modules/fidelidad/fidelidad.routes');
  assert.equal(fidelidadService.DEFAULT_META_SELLOS, 5);
  assert.equal(fidelidadService.DEFAULT_CANJE_MENSAJE, 'TU TARJETA YA FUE CANJEADA');

  const routeLayers = fidelidadRoutes.stack.filter((layer) => layer.route);
  for (const exp of [
    { path: '/mis-notificaciones', method: 'get' },
    { path: '/notificaciones/leer-todas', method: 'patch' },
    { path: '/notificaciones/:id/leer', method: 'patch' },
  ]) {
    const found = routeLayers.find(
      (l) => l.route.path === exp.path && l.route.methods[exp.method]
    );
    assert.ok(found, `Falta ruta ${exp.method.toUpperCase()} ${exp.path}`);
  }
});

test('authRoutes valida celular real, expone GET /check-email y resuelve MX de Google', async () => {
  assert.equal(authRoutes.isValidClientPhone('964123456'), true);
  assert.equal(authRoutes.isValidClientPhone('+51 964-123-456'), true);
  assert.equal(authRoutes.isValidClientPhone('000000000'), false);
  assert.equal(authRoutes.isValidClientPhone('12345'), false);

  assert.equal(await authRoutes.resolveGoogleMxStatus('gmail.com'), true);
  assert.equal(
    await authRoutes.resolveGoogleMxStatus('ccentesalon.com', async () => [
      { exchange: 'aspmx.l.google.com', priority: 1 },
    ]),
    true
  );
  assert.equal(
    await authRoutes.resolveGoogleMxStatus('ejemplo.com', async () => [
      { exchange: 'mail.ejemplo.com', priority: 10 },
    ]),
    false
  );

  const routeLayers = authRoutes.stack.filter((layer) => layer.route);
  const checkEmail = routeLayers.find(
    (l) => l.route.path === '/check-email' && l.route.methods.get
  );
  assert.ok(checkEmail, 'Falta ruta GET /check-email en auth.routes.js');

  assert.equal(authRoutes.normalizeDni('7123-4567'), '71234567');
  assert.equal(authRoutes.isValidDni('71234567'), true);
  assert.equal(authRoutes.isValidDni('00000000'), false);
  assert.equal(authRoutes.isValidDni('1234567'), false);
  assert.equal(authRoutes.isValidDni('123456789'), false);
});

test('authRoutes busca por columnas alternativas y verifica bcrypt desde password o password_hash', async () => {
  const conditions = authRoutes.buildLoginIdentifierConditions([
    'correo',
    'celular',
  ]);
  assert.deepEqual(conditions, [
    "LOWER(BTRIM(COALESCE(u.correo::text, ''))) = LOWER($1)",
    "BTRIM(COALESCE(u.celular::text, '')) = $1",
  ]);
  assert.deepEqual(authRoutes.buildLoginIdentifierConditions(['email', 'telefono']), [
    "LOWER(BTRIM(COALESCE(u.email::text, ''))) = LOWER($1)",
    "BTRIM(COALESCE(u.telefono::text, '')) = $1",
  ]);

  const hash = await bcrypt.hash('Admin1234', 4);
  assert.equal(await authRoutes.verifyStoredPassword('Admin1234', { password: hash }), true);
  assert.equal(await authRoutes.verifyStoredPassword('incorrecta', { password_hash: hash }), false);
});

test('db configura SSL para Supabase y Render, y lo omite en PostgreSQL local', () => {
  const db = require('../src/config/db');
  const envKeys = [
    'NODE_ENV',
    'DB_HOST',
    'DB_SSL',
    'DB_SSL_REJECT_UNAUTHORIZED',
    'DATABASE_URL',
  ];
  const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));

  try {
    process.env.NODE_ENV = 'production';
    process.env.DB_HOST = 'localhost';
    process.env.DB_SSL = 'false';
    process.env.DB_SSL_REJECT_UNAUTHORIZED = 'true';
    process.env.DATABASE_URL =
      'postgresql://user:pass@localhost:5432/ccente?sslmode=disable';

    const localConfig = db.buildPoolConfig();
    assert.equal(localConfig.ssl, undefined);
    assert.equal(new URL(localConfig.connectionString).searchParams.get('sslmode'), 'disable');

    process.env.NODE_ENV = 'development';
    process.env.DB_HOST = 'dpg-test.oregon-postgres.render.com';
    process.env.DB_SSL = '';
    process.env.DB_SSL_REJECT_UNAUTHORIZED = '';
    process.env.DATABASE_URL = '';
    assert.deepEqual(db.buildPoolConfig().ssl, { rejectUnauthorized: false });

    process.env.DB_HOST = 'localhost';
    process.env.DB_SSL = '';
    process.env.DB_SSL_REJECT_UNAUTHORIZED = '';
    assert.deepEqual(
      db.resolveSslConfig('postgresql://user:pass@dpg-test.oregon-postgres.render.com/ccente'),
      { rejectUnauthorized: false }
    );
    assert.deepEqual(
      db.resolveSslConfig('postgresql://user:pass@localhost:5432/ccente?sslmode=require'),
      { rejectUnauthorized: false }
    );
    assert.equal(
      db.resolveSslConfig('postgresql://user:pass@localhost:5432/ccente'),
      false
    );

    assert.deepEqual(
      db.resolveSslConfig('postgresql://postgres:pass@db.project-ref.supabase.co:5432/postgres'),
      { rejectUnauthorized: false }
    );
    process.env.DATABASE_URL =
      'postgresql://postgres.project-ref:pass@aws-0-region.pooler.supabase.com:6543/postgres?sslmode=require';
    const poolerConfig = db.buildPoolConfig();
    assert.deepEqual(poolerConfig.ssl, { rejectUnauthorized: false });
    assert.equal(new URL(poolerConfig.connectionString).searchParams.has('sslmode'), false);

    process.env.DB_SSL_REJECT_UNAUTHORIZED = 'true';
    assert.deepEqual(
      db.resolveSslConfig('postgresql://postgres:pass@db.project-ref.supabase.co:5432/postgres'),
      { rejectUnauthorized: true }
    );
    process.env.DB_SSL_REJECT_UNAUTHORIZED = '';

    process.env.DB_SSL = 'true';
    process.env.DATABASE_URL = 'postgresql://user:pass@db.example.test:5432/ccente';
    assert.deepEqual(db.buildPoolConfig().ssl, { rejectUnauthorized: false });

    process.env.NODE_ENV = 'production';
    process.env.DATABASE_URL = '';
    process.env.DB_HOST = 'db';
    process.env.DB_SSL = 'false';
    assert.equal(db.buildPoolConfig().ssl, undefined);
  } finally {
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
