# Despliegue en la nube del backend de StyleMate

> **ESTADO: PREPARADO, NO DESPLEGADO. La disponibilidad no está resuelta.**
> Este documento describe cómo desplegar **si Viviana lo autoriza expresamente**.
> Ningún proveedor fue contactado para crear recursos, ninguna variable real fue
> cargada y ningún comando de despliegue (`fly deploy`, `railway up`, blueprint
> de Render) fue ejecutado por TASK-071 o TASK-075. No se pidió ninguna
> credencial. **No se ha publicado el proyecto en GitHub.**

## 1. Alcance según el contrato v6

El contrato `docs/contratos/TASK-069-ENTREGA-FINAL.md` §1 fija que Supabase es
la fuente de persistencia y se consulta **directamente desde Flutter con RLS**;
Express queda reservado al **agente de recomendaciones** y a las **rutas de
salud**. Por tanto:

- La nube del backend no sustituye a Supabase ni habilita un guardarropas web.
- No se exponen rutas nuevas: solo `/api/v1/health` es pública; el resto exige
  JWT verificado y el propietario se deriva del token, nunca del cliente.
- No se realizan migraciones ni se tocan datos reales.
- No se implementa ni se despliega el panel administrativo del anexo: sigue
  pendiente de aprobación académica, tecnología y autorización de repositorio.

Archivos preparados (todos dentro de `Backend/`):

| Archivo | Función |
|---|---|
| `Dockerfile` | Imagen Node 20-alpine, `npm ci --omit=dev`, `NODE_ENV=production`, `PORT`, healthcheck `/api/v1/health`, usuario `node` (no root). |
| `.dockerignore` | TASK-075: excluye `.env`, `.env.*`, `node_modules`, `docs`, `test`, `supabase`, `.git`, logs y credenciales del contexto de build. |
| `.env.example` | Solo marcadores; incluye los límites opcionales del agente. Sin secretos. |
| `render.yaml` | Blueprint de Render con `healthCheckPath` y variables `sync: false`. Sin `service_role`. |
| `fly.toml` | Alternativa Fly.io; secretos fuera del archivo. Sin `service_role`. |
| `test/task071.cors.test.js` | Regresión: `*` solo fuera de producción; health público intacto. |

## 2. Variables de entorno (sin valores reales aquí)

Las variables se cargan en el panel del proveedor o con sus comandos de
secretos. **No se peguen valores en `render.yaml`, `fly.toml`, este documento,
`.env.example`, comentarios, logs ni commits.** `.env.example` solo contiene
marcadores.

| Variable | Producción | Uso y precisión |
|---|---|---|
| `SUPABASE_URL` | Obligatoria | URL del proyecto Supabase del backend. La app Flutter ya tiene su propia configuración pública; no es lo mismo. |
| `SUPABASE_ANON_KEY` | Obligatoria | Clave **publicable** usada por el backend para verificar el JWT de Supabase Auth. El cliente construido en `src/config/supabase.js` pasa el `Bearer <jwt>` de la usuaria para que RLS aplique. |
| `SUPABASE_SERVICE_ROLE_KEY` | **NO requerida; no cargar** | Privilegiada, bypass de RLS. Está declarada en `src/config/env.js` **solo por compatibilidad de exportación**: ningún archivo la consulta. No se pide, no se configura en Fly/Railway/Render, no se pone en `.env.example` y **nunca** en Flutter, logs, mensajes de error ni repositorio. La seguridad se apoya en JWT verificado con la clave publicable y en RLS. |
| `CORS_ORIGIN` | Obligatoria si hay cliente web | Origen HTTPS **exacto** autorizado, p. ej. `https://app.ejemplo.com`. `*` se rechaza en producción: la API no emite `Access-Control-Allow-Origin` y el navegador bloquea el origen cruzado (fail-closed). Sin valor también se cierra. Solo un origen por variable. La app Android nativa no aplica CORS. |
| `PORT` | La asigna la plataforma | La app lo lee (`process.env.PORT` vía `env.port`, defecto `3000`). Render y Railway lo inyectan; en Fly `PORT=3000` coincide con `internal_port = 3000`. No forzar un valor distinto. |
| `NODE_ENV` | `production` | Activa los límites de producción del agente, el CORS estricto y la imagen. |
| `RATE_LIMIT_WINDOW_MINUTES`, `RATE_LIMIT_MAX` | Opcionales | Ventana y máximo globales; valores por defecto seguros en `src/config/env.js`. |
| `AGENT_RATE_RECOMMEND`, `AGENT_RATE_FEEDBACK`, `AGENT_RATE_WINDOW_MINUTES` | Opcionales | Límites propios del agente, independientes del login. Defaults: 20/6 peticiones por ventana de 1 minuto en producción (30/10 en desarrollo). Marcadores añadidos en `.env.example`; cambiarlos solo con decisión de ORQ. |

Abrir CORS con `*` en producción quedaría registrado como problema de seguridad
(RNF-03 / §10.2 del DERCAS: HTTPS, CORS restringido y logs sin tokens ni fotos).

## 3. Fly.io CLI desde la carpeta local (sin GitHub)

Opción recomendada cuando no se quiere conectar un repositorio. Los comandos
se ejecutan **en la copia local de `Backend/`**, con la sesión de la propietaria.
**No ejecutar en esta tarea.**

```powershell
cd Backend
fly auth login                       # la propietaria inicia sesión; no compartir tokens
fly launch --no-deploy               # revisar lo detectado: Dockerfile, app, región
fly secrets set SUPABASE_URL="<valor>" SUPABASE_ANON_KEY="<valor>" CORS_ORIGIN="https://<origen>"
fly secrets set NODE_ENV=production   # PORT ya viene de fly.toml [env]
fly deploy                           # SOLO con autorización expresa
```

Antes de `fly deploy` comprobar que `app = "stylemate-api"` está disponible,
que `primary_region = "iad"` es la región deseada y que `[env] PORT = "3000"`
coincide con `internal_port = 3000`. `force_https = true` y el certificado
administrado dan la URL estable `https://<app>.fly.dev`. **No cargar
`SUPABASE_SERVICE_ROLE_KEY` con `fly secrets set`.**

`auto_stop_machines = true` y `min_machines_running = 0` ahorran consumo, pero
producen **arranques en frío**: la primera petición tras la parada puede tardar.
Ajustar `min_machines_running` solo según el plan aprobado y el presupuesto.

## 4. Railway CLI desde la carpeta local (sin GitHub)

También funciona sin subir el proyecto a GitHub: el CLI despliega el directorio
actual. Instalación del CLI según la plataforma (`npm i -g @railway/cli` o los
métodos de la documentación oficial); en Windows se admite npm o WSL. **No
ejecutar en esta tarea.**

```powershell
cd Backend
railway login                        # la propietaria inicia sesión
railway init                         # crear proyecto nuevo, o `railway link` si ya existe
railway variable set SUPABASE_URL        # el valor lo introduce la propietaria cuando se pida
railway variable set SUPABASE_ANON_KEY
railway variable set CORS_ORIGIN      # origen HTTPS exacto; nunca `*`
railway variable set NODE_ENV=production
railway up                           # despliega el directorio local; SOLO con autorización
railway domain                       # genera el dominio público https://<app>.up.railway.app
```

Railway detecta el `Dockerfile` y ejecuta `node src/index.js`. `PORT` lo inyecta
Railway: **no** sobrescribirlo con un valor arbitrario. Verificar el health con
§7 porque Railway no consume `healthCheckPath` de un Blueprint. El dominio
público es necesario para tener una URL fija en el `--dart-define` de Flutter.
**No cargar `SUPABASE_SERVICE_ROLE_KEY` en Variables.**

## 5. Render con repositorio PRIVADO (si se prefiere Blueprint)

Render usa un repositorio conectado para el Blueprint `render.yaml`. Si se elige
esta ruta, el repositorio `Backend` debe conectarse como **privado**: no se
hace público el código, no se crea una cuenta nueva en nombre de Viviana y no se
sube nada sin su autorización. Si no se quiere conectar ningún repositorio,
usar §3 o §4.

1. **Verificar planes antes de elegir.** En `render.yaml` `plan: free` es un
   marcador: confirmar en el panel que sigue vigente o sustituirlo por un plan
   pagado actual. No asumir que «free» existe hoy ni que sirve para producción.
2. Conectar el repositorio **privado** `Backend` a Render con la cuenta de la
   propietaria. Este agente no crea cuentas, repositorios ni despliegues.
3. Crear el servicio desde el Blueprint: `runtime: docker`,
   `dockerfilePath: ./Dockerfile`, `healthCheckPath: /api/v1/health`. Si el
   proveedor no admite Docker en el plan elegido, usar la alternativa comentada
   (`npm ci` / `npm start`) sin cambiar el código.
4. En el panel cargar solo `SUPABASE_URL`, `SUPABASE_ANON_KEY` y `CORS_ORIGIN`
   (`sync: false`). `NODE_ENV=production` viene del Blueprint y `PORT` lo
   inyecta Render. **No añadir `SUPABASE_SERVICE_ROLE_KEY`.**
5. Tomar la URL HTTPS estable (`https://<servicio>.onrender.com`) y comprobarla
   con §7. Si el plan suspende el servicio por inactividad, la URL tarda en
   responder: es comportamiento del plan, no fallo del código.

## 6. Costos y disponibilidad — evaluación honesta

**Verificado el 29 de noviembre de 2026** contra documentación pública oficial
(sujeto a cambio; volver a comprobar antes de cualquier decisión):

| Proveedor | Planes / créditos | Arranques en frío | HTTPS |
|---|---|---|---|
| **Fly.io** | Plan Free: US$1 único (7 días) sin tarjeta; US$5/mes con tarjeta, hasta 3 Machines. Máquina `shared-cpu-1x` 256 MB ≈ US$2,19/30 días encendida; apagada solo cobra rootfs. | Sí, con `auto_stop_machines = true`; `min_machines_running = 0` abarata pero retrasa la primera petición. | Certificados administrados; `*.fly.dev` con TLS; `force_https = true`. |
| **Railway** | Free Trial US$5 únicos/30 días; plan Free US$1/mes de crédito, 1 vCPU/0,5 GB; Hobby US$5/mes con siempre encendido. | Sí en Free: duerme tras 5–10 min sin tráfico saliente y despierta en la siguiente petición. | Dominio del proveedor con HTTPS; dominios propios: 0 en Free, 2 en Hobby (según tabla de límites). |
| **Render** | Existen Web Services Free (0,1 CPU/512 MB, 750 horas/mes, ancho de banda limitado), pero la propia documentación dice **no usarlos para producción**; verificar vigencia del plan. | Sí: se apaga tras 15 min sin tráfico y tarda ~1 min en volver; filesystem efímero. | TLS administrado y dominio `*.onrender.com`; dominios propios soportados. |

Fuentes consultadas (solo lectura):
<https://docs.fly.io/about/pricing.md>, <https://docs.fly.io/about/free-plan.md>,
<https://railway.com/pricing>, <https://docs.railway.com/develop/cli>,
<https://render.com/docs/free>.

Consecuencias para StyleMate: los arranques en frío son esperables y deben
tratarse con reintento controlado en Flutter (RNF-24), no como error del API.
Si se requiere URL fija con dominio propio, verificar los límites del plan
(Railway Free no incluye dominios propios). **Ningún plan «gratis» debe
asumirse como permanente ni como apto para producción sin decisión de Viviana.**

## 7. Comprobación del health y de la URL

Con la URL HTTPS real del proveedor:

```powershell
curl.exe -i https://<URL>/api/v1/health
```

Respuesta esperada: `200` y cuerpo exacto
`{"status":"ok","servicio":"StyleMate"}`. La respuesta **no** incluye token,
`service_role`, claves, versión interna, pila ni mensaje de error de ruta.
Si falla: revisar logs del proveedor, que `PORT`/`internal_port` coincidan, que
las variables estén cargadas y que `CORS_ORIGIN` no sea `*`.

Comprobación local obligatoria, antes de cualquier despliegue (sin Supabase
real). Instalar solo dependencias de producción, ejecutar la suite y arrancar
en modo producción:

```powershell
cd Backend
npm ci --omit=dev
npm test
$env:NODE_ENV='production'; $env:PORT='3000'; $env:CORS_ORIGIN='*'; npm start
# en otra terminal:
curl.exe -i http://localhost:3000/api/v1/health
curl.exe -i -H "Origin: https://externo.example" http://localhost:3000/api/v1/health
```

Con `CORS_ORIGIN='*'` en producción, **ninguna** de las dos respuestas debe traer
`Access-Control-Allow-Origin`. Con un origen explícito, solo ese origen debe
aparecer. Los resultados reales de TASK-075 se registran en el reporte de la
tarjeta; este documento no los declara aprobados por escrito.

## 8. Builds Flutter: URL de la API

`AppConfig.apiBaseUrl` (`Frontend/lib/core/config/app_config.dart`) espera
**solo el host**, sin barra final y **sin** `/api/v1`: los servicios ya
concatenan rutas como `/api/v1/health` o `/api/v1/agent/recommend`.

```powershell
flutter build apk --release --dart-define=API_BASE_URL=https://<URL>
```

Sustituir `<URL>` por la URL HTTPS estable obtenida en §3–§5 **después** de
verificar el health. Usar la misma URL en builds de prueba. El valor por defecto
de release y el manejo de `kReleaseMode` los ajusta FE en TASK-072 según el
contrato v6 §1; este documento no cambia código Flutter, no fija una URL
inventada y no publica un APK.

## 9. Seguridad y autorización pendiente

- JWT verificado en cada ruta; el propietario sale del token; RLS en Supabase.
- Storage privado y enlaces temporales; el backend no sirve fotos públicas.
- `service_role` no se carga: no está en `.env.example`, `render.yaml`,
  `fly.toml` ni en los comandos de secretos; en `env.js` queda solo como export
  de compatibilidad, documentado como no requerido y nunca en cliente.
- CORS `*` solo desarrollo; `.dockerignore` impide copiar `.env` al contexto.
- **No se ha desplegado; la disponibilidad del servicio en la nube no está
  resuelta.** Requiere autorización expresa de Viviana, decisión de ORQ y
  ejecución por la propietaria o por quien ella designe. TASK-071/TASK-075 solo
  prepararon archivos y ejecutaron pruebas locales.
