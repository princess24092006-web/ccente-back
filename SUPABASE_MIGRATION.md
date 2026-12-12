# Migracion a Supabase

## 1. Exportar PostgreSQL local (PowerShell)

Ejecuta desde `backend/`. Ajusta usuario, base, host y puerto a tu PostgreSQL local:

```powershell
$env:PGPASSWORD = "CONTRASENA_LOCAL"
pg_dump --host=localhost --port=5432 --username=postgres --dbname=ccente_salon_db --no-owner --no-acl --format=plain --file=.\ccente_salon.sql
Remove-Item Env:PGPASSWORD
```

Para importar mediante SQL Editor, genera un archivo con `INSERT` en vez de `COPY`:

```powershell
$env:PGPASSWORD = "CONTRASENA_LOCAL"
pg_dump --host=localhost --port=5432 --username=postgres --dbname=ccente_salon_db --no-owner --no-acl --column-inserts --rows-per-insert=50 --file=.\ccente_salon_editor.sql
Remove-Item Env:PGPASSWORD
```

## 2. Importar a Supabase

Haz la primera importación a una base Supabase vacía. En Supabase entra a **Project Settings -> Database -> Connect** y copia la URL de conexión:
- **Conexión directa** (puerto `5432`): ideal para `psql` desde equipos con soporte IPv6.
- **Session Pooler** (puerto `5432`): recomendada en VPS con solo IPv4 tanto para importar con `psql` como para `npm run db:migrate`.
- **Transaction Pooler** (puerto `6543`): recomendada para tráfico de la API en producción.

No publiques ni subas la URL ni la contraseña al repositorio; codifica los caracteres reservados de la contraseña (`@` -> `%40`, `#` -> `%23`, `/` -> `%2F`).

### Con `psql` (recomendado para bases grandes)

Desde `backend/`, pega la URL del Dashboard cuando PowerShell la solicite:

```powershell
$env:SUPABASE_DB_URL = Read-Host "DATABASE_URL de Supabase"
psql --set=ON_ERROR_STOP=on --file=.\ccente_salon.sql "$env:SUPABASE_DB_URL"
Remove-Item Env:SUPABASE_DB_URL
```

### Desde SQL Editor

1. En Supabase abre **SQL Editor** y crea una consulta nueva.
2. Abre `ccente_salon_editor.sql`, copia su contenido y ejecútalo. Si el archivo incluye líneas `\restrict` o `\unrestrict`, elimínalas: son comandos de `psql`, no SQL.
3. Si el archivo supera el límite del editor, importa con `psql`.

## 3. Probar la conexion antes de desplegar al VPS

Configura `DATABASE_URL` con la URL de Supabase y `DB_SSL=true` en `backend/.env`. Para el endpoint directo usa el puerto `5432`; para la API también puedes usar la URL de Transaction Pooler en `6543`. Ambas variantes activan SSL; `sslmode=require` también es reconocido.

Desde `backend/`, arranca la API:

```powershell
npm start
```

En otra terminal, consulta el endpoint local, que ejecuta `SELECT current_database(), NOW()` contra la base configurada:

```powershell
Invoke-RestMethod http://127.0.0.1:3000/api/health
```

Debe responder con `ok: true`, el nombre de la base y la hora del servidor. Antes de desplegar al VPS, aplica el esquema idempotente y confirma que no haya errores:

```powershell
npm run db:migrate
```

## Docker Compose

Con `DATABASE_URL` de Supabase en `backend/.env`, Compose puede iniciar solo la API, sin el contenedor `db`:

```powershell
docker compose up -d --build api
```

Para usar PostgreSQL local en Docker en vez de Supabase:

```powershell
docker compose --profile local-db up -d --build
```
