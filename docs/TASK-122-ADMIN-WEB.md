# TASK-122-BE — Admin Web: API administrativa y migración

| Control | Valor |
|---|---|
| Tarea | TASK-122-BE (fase implementación) |
| Contrato | `docs/contratos/TASK-122-ADMIN-WEB.md` v1 (CT-ADM-01) |
| DERCAS | ANX-ADM-01: RF-801–812; RN-26–33; RNF-32–35; CP-73–90 |
| Estado | IMPLEMENTADA Y PROBADA en Backend con dobles; SQL NO EJECUTADO |
| Aprobación académica | **NO REGISTRADA**. Este documento no la sustituye |
| Migración aplicada | **NO**. Ningún SQL se ejecutó contra Supabase real |
| Git | Sin staging, commit ni push |

## 1. Alcance entregado

- Rutas `/api/v1/admin`: `GET /session`, `GET /users`, `PATCH /users/:id/status`,
  `GET /catalogs/:type`, `POST /catalogs/:type`, `PATCH /catalogs/:type/:id`,
  `GET /statistics/summary`.
- Autorización administrativa en cada operación: JWT verificado → cuenta activa
  → membresía vigente, sin caché y sin confiar en roles del navegador.
- Migración reversible con `account_access`, `admin_memberships`,
  `catalog_entries`, `admin_audit_events`, RLS mínima y funciones acotadas.
- Procedimiento técnico `scripts/admin-bootstrap.js` (dry-run por defecto).
- Pruebas nuevas del contrato y de regresión.

## 2. Decisión de autorización y privilegios

1. **Funciones SQL `SECURITY DEFINER`** para toda lectura/escritura
   administrativa, con `set search_path = ''`, referencias cualificadas,
   `auth.uid()` interno y comprobación de cuenta activa + membresía
   (`public.admin_exigir_actor()`). Es la preferencia del contrato §7.
2. **Sin `service_role` en la API.** El adaptador
   (`src/services/admin.port.supabase.js`) usa el JWT de la persona para que
   RLS aplique. `authenticated` solo puede leer su propia fila de
   `account_access`/`admin_memberships`, valores activos de catálogo y ejecutar
   las RPC administrativas; `anon` no ejecuta nada.
3. **Credencial privilegiada solo en `scripts/admin-bootstrap.js`**, ejecutado
   por la operadora técnica fuera del panel con `SUPABASE_SERVICE_ROLE_KEY` en
   su entorno. Nunca en cliente, repositorio, respuestas ni logs.
4. **La autorización no procede del navegador**: los validadores Zod rechazan
   `userId`, `user_id`, `rol` y `role`; el actor sale de `req.userId`.

## 3. Suspensión efectiva (RN-27)

- API: `requireSupabaseJwt` consulta `account_access` filtrando por el
  `user_id` verificado. Fila ausente = activa (compatibilidad); `suspended` →
  `403 ACCOUNT_SUSPENDED`; error de consulta → `503` (falla cerrado).
  **Compatibilidad temporal:** mientras la migración no esté aplicada, la
  ausencia de la tabla (`PGRST205`/`42P01`) equivale a activa; cualquier otro
  error (red, permisos, RLS) sigue fallando cerrado y está probado.
- RLS/Storage: la migración aporta `public.es_cuenta_activa()` y la deja
  disponible, pero **no reescribe** las políticas existentes de las tablas de
  usuarias ni las de Storage. Esa revisión requiere otra tarea autorizada.
- Por eso **CP-78 queda PARCIAL**: probado en API con dobles; RLS/Storage real
  pendientes. No se declara aprobado.

## 3.1 Correcciones de la revisión ORQ

- **Motivos de auditoría (RNF-34):** la API sigue aceptando `motivo` de texto
  libre, pero se clasifica en un código cerrado (`solicitud_usuaria`,
  `inactividad`, `seguridad`, `soporte`, `operacion_tecnica`, `otro`) y solo el
  código llega a `account_access.motivo_codigo` y `admin_audit_events`. El SQL
  rechaza cualquier otro valor; probado que un correo en el motivo no se
  persiste.
- **Mapeo semántico (RN-28):** solo puede corregirse mientras el valor está en
  `borrador`. Un valor publicado (activo o inactivo) devuelve
  `CATALOG_MAPEO_PROTEGIDO` → `VALIDATION_ERROR` con mensaje propio: se crea un
  valor nuevo.
- **Idempotencia:** la firma incluye el código de motivo normalizado; un mismo
  `accionId` con motivo de otro código devuelve `IDEMPOTENCY_CONFLICT`.
- **Defensa en profundidad:** `account_access` y `admin_memberships` se filtran
  por el `user_id` verificado además de RLS.
- **Bootstrap transaccional:** la escritura es una única RPC
  `admin_bootstrap_membresia`, ejecutable solo por `service_role` y revocada
  para `anon`/`authenticated`; membresía y auditoría se confirman o revierten
  juntas (probado en Node con un solo RPC y previsto en el SQL de prueba con un
  trigger de fallo de auditoría, NO EJECUTADO).
- **Zona de reporte:** `REPORT_TIMEZONE` se valida al construir el servicio; no
  hay degradación silenciosa a UTC. El script no imprime el UUID de la cuenta.

## 3.2 Correcciones de la segunda revisión ORQ

- **Mapeo semántico por tipo (RN-28):** en categorías solo se admiten los roles
  canónicos reales del motor (`superior`, `inferior`, `vestido`, `calzado`,
  `chaqueta`, `accesorio`, `cartera`, fuente
  `src/agent/outfit.validator.js`); estilo y ocasión exigen `mapeo_semantico`
  nulo. Se aplica en el servicio Node y en las funciones SQL de alta y edición,
  con `VALIDATION_ERROR` y mensaje claro. Probado en Node (valor permitido, no
  permitido, estilo/ocasión y edición) y previsto en el SQL de prueba (NO
  EJECUTADO).
- **Privilegios mínimos:** la migración hace `revoke all` explícito para
  `anon`, `authenticated` y `public` en las cuatro tablas administrativas y
  vuelve a conceder solo `select` en `account_access`, `admin_memberships` y
  `catalog_entries`; `admin_audit_events` queda sin privilegios de cliente.
  Evita heredar grants por defecto de Supabase. **RLS sigue siendo la segunda
  capa**: revocar privilegios no sustituye las políticas. El SQL de prueba
  incluye comprobaciones con `has_table_privilege` (NO EJECUTADO).

## 3.3 Corrección de integración: revocación en el bootstrap

- `admin_bootstrap_membresia` ya no usa `INSERT ... ON CONFLICT`: bifurca
  `update` si la membresía existe e `insert` solo al conceder por primera vez.
  Al revocar se conserva `concedido_en` y se fija `revocado_en`; revocar una
  membresía inexistente devuelve `NOT_FOUND` en lugar de inventar una concesión.
  Esto corrige el `ERROR 23502` de la integración real (el NOT NULL se validaba
  sobre la fila propuesta antes del conflicto).
- El SQL de prueba añade una revocación real que comprueba estado, conservación
  de `concedido_en`, `revocado_en` y auditoría (**NO EJECUTADO** localmente).
- Prueba Node: forma de la llamada de revocación y RPC única con resultado
  propagado. El límite del `NOT NULL` es comportamiento de PostgreSQL y **no se
  puede reproducir sin base real**; queda cubierto por el SQL de prueba.

## 4. Archivos

Nuevos (todos en la tabla BE de TASK-122):

- `src/middlewares/adminAuth.js`, `src/validators/admin.validator.js`,
  `src/routes/admin.routes.js`, `src/controllers/admin.controller.js`,
  `src/services/admin.service.js`, `src/services/admin.port.supabase.js`,
  `src/services/admin.errors.js`.
- `supabase/migrations/20261206_task122_admin_web.sql` y `_rollback.sql`.
- `supabase/tests/20261206_task122_admin_web_test.sql`.
- `scripts/admin-bootstrap.js`.
- `test/task122.admin.{auth,users,catalogs,metrics,contract}.test.js`.
- Este documento.

Modificados (solo lo autorizado):

- `src/app.js`: monta `/api/v1/admin`.
- `src/middlewares/authJwt.js`: comprobación de cuenta activa inyectable.
- `src/config/supabase.js`: cliente por token (`createSupabaseClientForToken`).
- `.env.example`: marcadores `REPORT_TIMEZONE` y comentario del bootstrap.

## 5. Pruebas realmente ejecutadas

Comando: `npm test` en `Backend/` (Node v26.13.0, sin red ni Supabase real).

| Ejecución | Resultado real |
|---|---|
| Suite completa `node --test` | **375 tests, 375 aprobados, 0 fallidos** |
| Nuevos TASK-122 (5 archivos) | **62 tests, 62 aprobados** |
| SQL `20261206_task122_admin_web_test.sql` | **NO EJECUTADO**: no hay PostgreSQL/psql autorizado en el entorno |
| Migración / reversión | **NO EJECUTADA**: sin autorización para Supabase real |
| `scripts/admin-bootstrap.js` contra Supabase | **NO EJECUTADO**: sin credencial ni entorno; se prueban sus funciones puras |

## 6. CP: evidencia y estado

| CP | Estado | Evidencia |
|---|---|---|
| CP-73 | Probado con dobles | Sesión + capacidades (`task122.admin.auth/users`) |
| CP-74 | Probado con dobles | 401 sin token/inválido, sin datos |
| CP-75 | Parcial | Denegación a usuaria normal; no existe ruta de armario ajeno que probar |
| CP-76 | Parcial | Rol en cabecera no concede; consultas directas a Supabase pendientes (SQL no ejecutado) |
| CP-77 | Probado con dobles | Revocación con JWT vigente bloquea |
| CP-78 | **PARCIAL** | API probada; RLS/Storage pendientes → no aprobado |
| CP-79 | Parcial | API con doble; preservación real de inventario pendiente |
| CP-80 | Probado con dobles | Autosuspensión y último administrador; concurrencia real en SQL no ejecutada |
| CP-81–84 | Probado con dobles | Base protegida, borrador, edición e historia; integración Android pendiente |
| CP-85–88 | Probado con dobles | Umbral, supresión, ceros y rango; SQL real no ejecutado |
| CP-89 | **NO EJECUTADO** | Reversión por fallo de auditoría es transaccional en SQL; sin entorno real |
| CP-90 | Probado con dobles | Idempotencia y conflicto de versión |
| CP-91 | FE | Fuera de BE |
| CP-92 | Parcial | Regresiones backend 375/375; dispositivo Android NO EJECUTADO |

Ningún CP se marca aprobado en entorno real.

## 7. Riesgos, límites y pendientes

- La aprobación académica de la ampliación sigue **no registrada**.
- La migración y su reversión no se han aplicado ni probado en PostgreSQL real.
- Las tablas `garments`, `saved_outfits`, `outfit_plans` y
  `outfit_usage_events` se asumen con los nombres/columnas usados por M6/M7; el
  SQL de métricas debe validarse contra el esquema real antes de aplicarse.
- La migración de catálogos desde las etiquetas `text[]` del PDF sigue sin
  decidirse (contrato §11); esta entrega no toca datos móviles.
- Retención de auditoría y TTL de URLs firmadas: pendientes de decisión.
- Siguiente dependencia: revisión de ORQ, aplicación autorizada de la
  migración en un entorno de prueba y ejecución real de CP-73–90.
