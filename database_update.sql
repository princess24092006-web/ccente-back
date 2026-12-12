-- ============================================================================
-- CCente Salon Spa - Inicialización y Migración Idempotente PostgreSQL 16/18
-- Contexto: Servicios capilares (sin faciales ni uñas) en Centro y El Tambo.
-- Funciona tanto en una BD vacía nueva (nube) como sobre ccente_salon_db local.
-- Ejecutar con: npm run db:migrate  o  psql "$DATABASE_URL" -f database_update.sql
-- ============================================================================

-- 0. Tipos ENUM base y tablas núcleo (creación idempotente para BD nueva)
DO $$
BEGIN
    CREATE TYPE rol_usuario AS ENUM ('CLIENTE', 'ADMIN', 'ASISTENTE', 'ESTILISTA');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    CREATE TYPE estado_cita AS ENUM ('PENDIENTE_WHATSAPP', 'CONFIRMADA', 'COMPLETADA', 'CANCELADA', 'EN_PROCESO');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    CREATE TYPE estado_promo AS ENUM ('ACTIVA', 'INACTIVA');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS sedes (
    id SERIAL PRIMARY KEY,
    nombre VARCHAR(120) NOT NULL,
    direccion VARCHAR(255) NOT NULL DEFAULT '',
    telefono VARCHAR(30),
    activo BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS usuarios (
    id SERIAL PRIMARY KEY,
    nombre_completo VARCHAR(180) NOT NULL,
    email VARCHAR(180) NOT NULL UNIQUE,
    telefono VARCHAR(30) NOT NULL DEFAULT '000000000',
    dni VARCHAR(12),
    password_hash VARCHAR(255) NOT NULL,
    rol rol_usuario DEFAULT 'CLIENTE'::rol_usuario,
    sede_id INT REFERENCES sedes(id) ON DELETE SET NULL,
    google_id VARCHAR(150),
    avatar_url TEXT,
    fecha_registro TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS servicios (
    id SERIAL PRIMARY KEY,
    nombre VARCHAR(180) NOT NULL,
    descripcion TEXT,
    duracion_base_min INT NOT NULL DEFAULT 60,
    precio_base NUMERIC(10, 2) NOT NULL DEFAULT 0,
    categoria VARCHAR(100) NOT NULL DEFAULT 'Tratamientos',
    tipo_cabello_compatible VARCHAR(180),
    nivel_danio_minimo VARCHAR(80),
    imagen_url VARCHAR(500),
    estado BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS promociones (
    id SERIAL PRIMARY KEY,
    titulo VARCHAR(180) NOT NULL,
    descripcion TEXT NOT NULL DEFAULT '',
    precio_oferta NUMERIC(10, 2) NOT NULL DEFAULT 0,
    fecha_inicio DATE NOT NULL DEFAULT CURRENT_DATE,
    fecha_fin DATE NOT NULL DEFAULT (CURRENT_DATE + 30),
    estado estado_promo DEFAULT 'ACTIVA'::estado_promo,
    sede_id INT REFERENCES sedes(id) ON DELETE SET NULL,
    imagen_url VARCHAR(500),
    servicio_id INT REFERENCES servicios(id) ON DELETE SET NULL,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS citas (
    id SERIAL PRIMARY KEY,
    cliente_id INT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    servicio_id INT NOT NULL REFERENCES servicios(id) ON DELETE RESTRICT,
    estilista_id INT REFERENCES usuarios(id) ON DELETE SET NULL,
    sede_id INT NOT NULL REFERENCES sedes(id) ON DELETE RESTRICT,
    fecha_cita DATE NOT NULL,
    hora_inicio TIME NOT NULL,
    duracion_calculada_min INT NOT NULL,
    hora_fin TIME NOT NULL,
    origen VARCHAR(30) NOT NULL DEFAULT 'APP',
    estado estado_cita DEFAULT 'PENDIENTE_WHATSAPP'::estado_cita,
    whatsapp_token_confirmacion VARCHAR(120),
    notas_diagnostico TEXT,
    monto_total NUMERIC(10, 2) NOT NULL DEFAULT 0,
    promocion_id INT REFERENCES promociones(id) ON DELETE SET NULL,
    fecha_creacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP DEFAULT NOW()
);

-- 1. Soporte para autenticación con Google, DNI obligatorio y avatar en tabla usuarios
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS google_id VARCHAR(150);
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS dni VARCHAR(12);
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS fecha_registro TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();
CREATE UNIQUE INDEX IF NOT EXISTS idx_usuarios_google_id
    ON usuarios (google_id) WHERE google_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_usuarios_dni
    ON usuarios (dni) WHERE dni IS NOT NULL AND TRIM(dni) <> '';

-- 2. Asegurar estado 'EN_PROCESO' en el ENUM estado_cita
ALTER TYPE estado_cita ADD VALUE IF NOT EXISTS 'EN_PROCESO';

-- 3. Vincular promociones en citas y promociones -> servicios capilares
ALTER TABLE citas ADD COLUMN IF NOT EXISTS promocion_id INT REFERENCES promociones(id) ON DELETE SET NULL;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();
ALTER TABLE promociones ADD COLUMN IF NOT EXISTS servicio_id INT REFERENCES servicios(id) ON DELETE SET NULL;

-- 4. Sedes oficiales CCente Salon Spa (Centro y El Tambo)
INSERT INTO sedes (nombre, direccion, telefono, activo)
SELECT 'Centro', 'Jr. Arequipa 313 – Huancayo', '', TRUE
WHERE NOT EXISTS (SELECT 1 FROM sedes WHERE LOWER(nombre) = 'centro');

INSERT INTO sedes (nombre, direccion, telefono, activo)
SELECT 'El Tambo', 'Jr. Libertad 330 – El Tambo', '', TRUE
WHERE NOT EXISTS (SELECT 1 FROM sedes WHERE LOWER(nombre) LIKE '%tambo%');

UPDATE sedes
   SET direccion = 'Jr. Arequipa 313 – Huancayo'
 WHERE LOWER(nombre) = 'centro'
   AND (direccion IS NULL OR TRIM(direccion) = '' OR LOWER(direccion) NOT LIKE '%arequipa 313%');

UPDATE sedes
   SET direccion = 'Jr. Libertad 330 – El Tambo'
 WHERE LOWER(nombre) LIKE '%tambo%'
   AND (direccion IS NULL OR TRIM(direccion) = '' OR LOWER(direccion) NOT LIKE '%libertad 330%');

-- 5. Configuración de servicios capilares por sede (sin modificar código)
ALTER TABLE servicios ADD COLUMN IF NOT EXISTS imagen_url TEXT;

CREATE TABLE IF NOT EXISTS servicio_sede (
    id SERIAL PRIMARY KEY,
    servicio_id INT NOT NULL REFERENCES servicios(id) ON DELETE CASCADE,
    sede_id INT NOT NULL REFERENCES sedes(id) ON DELETE CASCADE,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    precio_override NUMERIC(10, 2),
    duracion_override_min INT,
    updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
    UNIQUE (servicio_id, sede_id)
);

ALTER TABLE servicio_sede ADD COLUMN IF NOT EXISTS precio_override NUMERIC(10, 2);
ALTER TABLE servicio_sede ADD COLUMN IF NOT EXISTS duracion_override_min INT;
ALTER TABLE servicio_sede ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_servicio_sede_lookup
    ON servicio_sede (sede_id, activo, servicio_id);

-- Desactivar servicios ajenos al giro capilar (faciales, uñas, masajes) si existieran
UPDATE servicios
   SET estado = FALSE
 WHERE LOWER(COALESCE(categoria, '')) ~ '(facial|uñ|una|manicur|pedicur|masaje|depila)'
    OR LOWER(COALESCE(nombre, '')) ~ '(facial|uñ|manicur|pedicur|masaje corporal)';

-- Sembrar disponibilidad inicial de servicios activos en todas las sedes activas
INSERT INTO servicio_sede (servicio_id, sede_id, activo)
SELECT srv.id, s.id, COALESCE(srv.estado, TRUE)
  FROM servicios srv
 CROSS JOIN sedes s
 WHERE s.activo IS DISTINCT FROM FALSE
ON CONFLICT (servicio_id, sede_id) DO NOTHING;

-- 6. Módulo de Fidelidad independiente por sede (marcación y anulación exclusiva para ADMIN)
CREATE TABLE IF NOT EXISTS fidelidad_cuentas (
    id SERIAL PRIMARY KEY,
    cliente_id INT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    sede_id INT REFERENCES sedes(id) ON DELETE CASCADE,
    sellos_actuales INT NOT NULL DEFAULT 0 CHECK (sellos_actuales >= 0),
    sellos_totales INT NOT NULL DEFAULT 0 CHECK (sellos_totales >= 0),
    canjes_totales INT NOT NULL DEFAULT 0 CHECK (canjes_totales >= 0),
    meta_sellos INT NOT NULL DEFAULT 5 CHECK (meta_sellos > 0),
    ultima_marcacion_at TIMESTAMP,
    actualizado_por_admin_id INT REFERENCES usuarios(id) ON DELETE SET NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

ALTER TABLE fidelidad_cuentas ADD COLUMN IF NOT EXISTS sede_id INT REFERENCES sedes(id) ON DELETE CASCADE;
ALTER TABLE fidelidad_cuentas ADD COLUMN IF NOT EXISTS sellos_actuales INT NOT NULL DEFAULT 0;
ALTER TABLE fidelidad_cuentas ADD COLUMN IF NOT EXISTS sellos_totales INT NOT NULL DEFAULT 0;
ALTER TABLE fidelidad_cuentas ADD COLUMN IF NOT EXISTS canjes_totales INT NOT NULL DEFAULT 0;
ALTER TABLE fidelidad_cuentas ADD COLUMN IF NOT EXISTS meta_sellos INT NOT NULL DEFAULT 5;
ALTER TABLE fidelidad_cuentas ADD COLUMN IF NOT EXISTS ultima_marcacion_at TIMESTAMP;
ALTER TABLE fidelidad_cuentas ADD COLUMN IF NOT EXISTS actualizado_por_admin_id INT REFERENCES usuarios(id) ON DELETE SET NULL;
ALTER TABLE fidelidad_cuentas ADD COLUMN IF NOT EXISTS created_at TIMESTAMP NOT NULL DEFAULT NOW();
ALTER TABLE fidelidad_cuentas ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW();
ALTER TABLE fidelidad_cuentas DROP CONSTRAINT IF EXISTS fidelidad_cuentas_cliente_id_key;
DROP INDEX IF EXISTS fidelidad_cuentas_cliente_id_key;

ALTER TABLE fidelidad_cuentas ALTER COLUMN meta_sellos SET DEFAULT 5;
UPDATE fidelidad_cuentas SET meta_sellos = 5 WHERE meta_sellos <> 5;

-- 6B. Bandeja de notificaciones y bitácora de clienta (canjes de fidelidad, avisos)
CREATE TABLE IF NOT EXISTS notificaciones (
    id SERIAL PRIMARY KEY,
    cliente_id INT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    sede_id INT REFERENCES sedes(id) ON DELETE SET NULL,
    admin_id INT REFERENCES usuarios(id) ON DELETE SET NULL,
    tipo VARCHAR(40) NOT NULL DEFAULT 'FIDELIDAD_CANJE',
    titulo VARCHAR(160) NOT NULL,
    mensaje TEXT NOT NULL,
    leida BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notificaciones_cliente
    ON notificaciones (cliente_id, created_at DESC);

CREATE TABLE IF NOT EXISTS fidelidad_movimientos (
    id SERIAL PRIMARY KEY,
    cliente_id INT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    cita_id INT REFERENCES citas(id) ON DELETE SET NULL,
    sede_id INT REFERENCES sedes(id) ON DELETE SET NULL,
    admin_id INT NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
    tipo VARCHAR(20) NOT NULL CHECK (tipo IN ('MARCACION', 'CANJE', 'AJUSTE')),
    cantidad INT NOT NULL DEFAULT 1,
    puntos_o_sellos INT NOT NULL DEFAULT 1,
    nota TEXT DEFAULT '',
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

ALTER TABLE fidelidad_movimientos ADD COLUMN IF NOT EXISTS sede_id INT REFERENCES sedes(id) ON DELETE SET NULL;
ALTER TABLE fidelidad_movimientos ADD COLUMN IF NOT EXISTS cantidad INT NOT NULL DEFAULT 1;
ALTER TABLE fidelidad_movimientos ADD COLUMN IF NOT EXISTS puntos_o_sellos INT NOT NULL DEFAULT 1;
ALTER TABLE fidelidad_movimientos ADD COLUMN IF NOT EXISTS nota TEXT DEFAULT '';
ALTER TABLE fidelidad_movimientos ADD COLUMN IF NOT EXISTS created_at TIMESTAMP NOT NULL DEFAULT NOW();

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'fidelidad_movimientos' AND column_name = 'creado_en'
    ) THEN
        EXECUTE 'UPDATE fidelidad_movimientos SET created_at = COALESCE(created_at, creado_en, NOW()) WHERE created_at IS NULL';
    END IF;
END $$;

UPDATE fidelidad_movimientos
   SET cantidad = COALESCE(cantidad, puntos_o_sellos, 1),
       puntos_o_sellos = COALESCE(puntos_o_sellos, cantidad, 1)
 WHERE cantidad IS NULL OR puntos_o_sellos IS NULL;

ALTER TABLE fidelidad_movimientos ALTER COLUMN puntos_o_sellos SET DEFAULT 1;
ALTER TABLE fidelidad_movimientos ALTER COLUMN puntos_o_sellos SET NOT NULL;
ALTER TABLE fidelidad_movimientos ALTER COLUMN cantidad SET DEFAULT 1;
ALTER TABLE fidelidad_movimientos ALTER COLUMN cantidad SET NOT NULL;

UPDATE fidelidad_cuentas fc
   SET sede_id = COALESCE(
     (SELECT fm.sede_id
        FROM fidelidad_movimientos fm
       WHERE fm.cliente_id = fc.cliente_id AND fm.sede_id IS NOT NULL
       ORDER BY fm.created_at DESC, fm.id DESC
       LIMIT 1),
     (SELECT u.sede_id FROM usuarios u WHERE u.id = fc.cliente_id),
     (SELECT id FROM sedes WHERE activo IS DISTINCT FROM FALSE ORDER BY id ASC LIMIT 1)
   )
 WHERE fc.sede_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_fidelidad_cuentas_cliente_sede
    ON fidelidad_cuentas (cliente_id, sede_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_fidelidad_unica_cita_marcacion
    ON fidelidad_movimientos (cita_id)
    WHERE cita_id IS NOT NULL AND tipo = 'MARCACION';

CREATE INDEX IF NOT EXISTS idx_fidelidad_mov_cliente
    ON fidelidad_movimientos (cliente_id, created_at DESC);

-- 7. Índices de rendimiento para validación anti-solapamiento en citas
CREATE INDEX IF NOT EXISTS idx_citas_disponibilidad
    ON citas (sede_id, fecha_cita, estado, estilista_id);

CREATE INDEX IF NOT EXISTS idx_citas_cliente_fecha
    ON citas (cliente_id, fecha_cita DESC, hora_inicio DESC);

-- 8. Contenido editable del salón para cartelera y referencia WhatsApp
CREATE TABLE IF NOT EXISTS contenido_salon (
    clave VARCHAR(80) PRIMARY KEY,
    valor TEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

INSERT INTO contenido_salon (clave, valor) VALUES
    ('whatsapp_numero', '51952374069'),
    ('whatsapp_display', '952374069'),
    ('titulo_cartelera', 'Especialistas en Alisados de Seda y Cuidado Capilar Orgánico'),
    ('subtitulo_cartelera', 'Servicios exclusivos para cabello en Centro y El Tambo · 0% Formol'),
    ('horario_atencion', 'Lunes a Domingo · 09:00 AM a 09:00 PM'),
    ('mensaje_asesoria', 'Realiza un diagnóstico capilar gratuito con nuestras estilistas certificadas en Huancayo.'),
    ('nota_bioseguridad', 'Protocolos certificados y fórmulas sin formol en Sede Centro y Sede El Tambo.')
ON CONFLICT (clave) DO NOTHING;

-- 9. Catálogo completo de servicios del salón (Centro y El Tambo)
UPDATE servicios
   SET categoria = 'Alisados'
 WHERE LOWER(nombre) LIKE '%alisado%' OR LOWER(nombre) LIKE '%laceado%';

INSERT INTO servicios (nombre, categoria, descripcion, precio_base, duracion_base_min, tipo_cabello_compatible, estado)
SELECT v.nombre, v.categoria, v.descripcion, v.precio_base, v.duracion_base_min, v.tipo_cabello, TRUE
  FROM (
    VALUES
      ('Alisado de Cacao', 'Alisados', 'Alisado nutritivo a base de cacao orgánico con brillo espejo y control de frizz.', 180.00, 150, 'Cabello con frizz o seco'),
      ('Alisado de Brasilero', 'Alisados', 'Alisado brasilero clásico libre de formol para liso natural y suave.', 160.00, 150, 'Todo tipo de cabello'),
      ('Alisado Matiz', 'Alisados', 'Alisado con matizador violeta para neutralizar visos naranjas o amarillos.', 200.00, 160, 'Cabello rubio o decolorado'),
      ('Alisado Orgánico Premium', 'Alisados', 'Fórmula orgánica premium 0% formol con sellado térmico de larga duración.', 220.00, 180, 'Todo tipo de cabello'),
      ('Alisado Vegano Premium', 'Alisados', 'Alisado 100% vegano enriquecido con aceites botánicos y aminoácidos.', 230.00, 180, 'Cabello sensibilizado'),
      ('Alisado Gold Fuerte', 'Alisados', 'Alisado intensivo de alta disciplina para rizos cerrados o cabello rebelde.', 240.00, 180, 'Cabello grueso o muy rizado'),
      ('Lisoplastia', 'Alisados', 'Alisado reconstructivo con proteínas y ácido hialurónico capilar.', 210.00, 150, 'Cabello ondulado o poroso'),
      ('Laceado Japonés', 'Alisados', 'Liso perfecto y duradero desde la raíz con acabado seda.', 250.00, 180, 'Cabello natural u ondulado'),
      ('Tratamiento Chocolate', 'Tratamientos', 'Hidratación profunda antioxidante con extracto de cacao y queratina.', 90.00, 60, 'Cabello opaco o reseco'),
      ('Tratamiento Stereo', 'Tratamientos', 'Terapia reparadora intensiva de sellado de cutícula y suavidad inmediata.', 100.00, 60, 'Todo tipo de cabello'),
      ('Tratamiento Fusion Wella', 'Tratamientos', 'Reconstrucción intensiva Wella Professionals con aminoácidos de seda.', 130.00, 60, 'Cabello dañado o quebradizo'),
      ('Tratamiento Color Motion', 'Tratamientos', 'Protección y brillo prolongado para cabellos teñidos con tecnología Wella.', 130.00, 60, 'Cabello tinturado'),
      ('Botox Orgánico', 'Botox', 'Rejuvenecimiento capilar libre de formol que rellena la fibra y elimina el frizz.', 135.00, 75, 'Todo tipo de cabello'),
      ('Tratamiento Células Madre Alfaparf', 'Tratamientos', 'Terapia multiplicadora de belleza Alfaparf con células madre vegetales.', 140.00, 60, 'Cabello sensibilizado'),
      ('Tratamiento Italiano Reparador', 'Tratamientos', 'Ritual italiano de reconstrucción profunda para fibra capilar maltratada.', 120.00, 60, 'Cabello dañado'),
      ('Tratamiento Hidroshot', 'Tratamientos', 'Choque intensivo de hidratación molecular para recuperar elasticidad.', 95.00, 50, 'Cabello deshidratado'),
      ('Mascarilla Cítrica', 'Tratamientos', 'Sellado ácido de cutícula con vitaminas cítricas y brillo luminoso.', 75.00, 45, 'Todo tipo de cabello'),
      ('Tratamiento Rizos', 'Tratamientos', 'Definición, nutrición y control de frizz para ondas y rizos naturales.', 110.00, 60, 'Cabello rizado u ondulado'),
      ('Tratamiento Vegano', 'Tratamientos', 'Nutrición botánica intensiva libre de sulfatos, parabenos y siliconas.', 115.00, 60, 'Todo tipo de cabello'),
      ('Tratamiento de Shot de Keratina y Colágeno', 'Tratamientos', 'Dosis concentrada de keratina hidrolizada y colágeno marino.', 125.00, 60, 'Cabello poroso o procesado'),
      ('Tratamiento Davines', 'Tratamientos', 'Ritual botánico italiano Davines de reparación y suavidad sedosa.', 145.00, 60, 'Todo tipo de cabello'),
      ('Tratamiento Células Madre Alfaparf para Rizos', 'Tratamientos', 'Terapia Alfaparf especializada en hidratar, definir y fortalecer rizos.', 145.00, 60, 'Cabello rizado'),
      ('Tinte Raíz', 'Color', 'Retoque uniforme de crecimiento con cobertura total y protección capilar.', 95.00, 75, 'Cabello con tintura previa'),
      ('Baño de Color', 'Color', 'Matiz y revitalización de tono con brillo intenso sin amoníaco.', 110.00, 75, 'Todo tipo de cabello'),
      ('Tinte Completo', 'Color', 'Coloración integral de raíz a puntas con hidratación post-color.', 145.00, 105, 'Todo tipo de cabello'),
      ('Decapage', 'Color', 'Arrastre controlado de pigmento oscuro con protección de fibra capilar.', 180.00, 120, 'Cabello con tinte oscuro'),
      ('Mechas Balayage', 'Mechas', 'Degradado luminoso a mano alzada con matiz personalizado y protección plex.', 240.00, 180, 'Todo tipo de cabello'),
      ('Mechas Ombre', 'Mechas', 'Transición suave de tono oscuro a puntas iluminadas de alto impacto.', 230.00, 180, 'Todo tipo de cabello'),
      ('Mechas Flamboyage', 'Mechas', 'Iluminación orgánica multidimensional sin efecto raíz marcada.', 240.00, 180, 'Todo tipo de cabello'),
      ('Mechas Morena Iluminada', 'Mechas', 'Reflejos cálidos caramelo o avellana diseñados para bases oscuras.', 220.00, 165, 'Cabello castaño o negro'),
      ('Mechas Ginger', 'Mechas', 'Tonos cobrizos luminosos con acabado vibrante y protección de color.', 230.00, 165, 'Todo tipo de cabello'),
      ('Mechas Oro', 'Mechas', 'Mechas doradas cálidas de alta luminosidad con matiz protector.', 235.00, 165, 'Todo tipo de cabello'),
      ('Mechas Blonde', 'Mechas', 'Rubio global o mechas platinadas/beige con tratamiento reconstructor.', 260.00, 180, 'Cabello sano o evaluado'),
      ('Corte Diseño & Brushing', 'Corte', 'Asesoría de visagismo, corte de diseño y estilizado con cepillo.', 45.00, 45, 'Todo tipo de cabello'),
      ('Corte de Puntas', 'Corte', 'Limpieza de puntas abiertas manteniendo el largo y forma del cabello.', 35.00, 35, 'Todo tipo de cabello'),
      ('Maquillaje Social', 'Maquillaje', 'Maquillaje duradero de acabado luminoso para eventos de día o noche.', 90.00, 60, 'Todo tipo de piel'),
      ('Maquillaje Profesional', 'Maquillaje', 'Maquillaje de alta definición para novias, quinceañeras y sesiones.', 140.00, 75, 'Todo tipo de piel'),
      ('Peinado Ondas & Estilizado', 'Peinado', 'Ondas al agua, volumen o planchado pulido para eventos.', 65.00, 45, 'Todo tipo de cabello'),
      ('Peinado Recogido / Gala', 'Peinado', 'Recogido elegante o semirecogido estructurado de larga duración.', 95.00, 60, 'Todo tipo de cabello')
  ) AS v(nombre, categoria, descripcion, precio_base, duracion_base_min, tipo_cabello)
 WHERE NOT EXISTS (
   SELECT 1 FROM servicios s WHERE LOWER(TRIM(s.nombre)) = LOWER(TRIM(v.nombre))
 );

INSERT INTO servicio_sede (servicio_id, sede_id, activo)
SELECT srv.id, s.id, COALESCE(srv.estado, TRUE)
  FROM servicios srv
 CROSS JOIN sedes s
 WHERE s.activo IS DISTINCT FROM FALSE
ON CONFLICT (servicio_id, sede_id) DO NOTHING;
