# TASK-096-BE — diagnóstico, corrección y QA

- **ID / fase:** `TASK-096-BE`; `DIAGNOSTICO + CORRECCION + QA`.
- **Fecha:** 2 de diciembre de 2026.
- **Rol:** BE, sin subagentes; respuesta en español.
- **Estado:** `PARCIAL`. Se verifica un backend sintético sin regresiones y el despliegue remoto existente sin JWT; **no se verifica una recomendación real autenticada**, persistencia Supabase real, Storage real, RLS real ni CP físicos.
- **Contrato:** se conserva el contrato existente; no se añade API, no se cambia resultado observable, no se cambia tecnología, no se crea proveedor externo, no se modifica Frontend ni Supabase. No se corrige código de producción porque no se reprodujo una causa backend exacta con datos reales; se corrigen únicamente tres pruebas nuevas defectuosas y se vuelven a ejecutar.
- **Corrección realizada:** no hay cambios en `Backend/src`. Se añaden únicamente pruebas `task096.*` permitidas y este informe. No se alteran pruebas existentes, manifests, permisos, `.env`, migraciones, contratos ni código Frontend.

## 1. Fuentes y límites

### Leídas y confirmadas

- `AGENTS.md`, `docs/orquestacion/README.md`, `docs/tareas/TASK-096.md`; referencias documentales `docs/orquestacion/PLANTILLA_TAREA.md`, `docs/orquestacion/SEGUIMIENTO-GENERAL.md` no se leen como fuente sustantiva.
- `docs/contratos/TASK-054-HISTORIAL-ESTADISTICAS.md`, en particular el contrato M6/M7 vigente; no se modifica.
- `Backend/package.json`, scripts real `test = node --test`, `Backend/scripts/verify-agent.mjs`, código `src/app.js`, `src/index.js`, `src/config/env.js`, `src/config/supabase.js`, middleware auth/errors/validate, agent `orchestrator.js`, `tools.js`, `outfit.validator.js`, `preferences.model.js`, `makeup.model.js`, controladores/rutas/validators `agent`, `history`, `stats`, `makeup`, servicios/puertos M6/M7/M5, `supabaseAuth.service.js`, `color.*`, pruebas reales y soportes sintéticos.
- `Backend/supabase/migrations/20261128_task056_historial_m6.sql`, `20261130_task086_makeup_products.sql`; no se ejecutan. Listados `Backend/supabase/migrations`, `backup`, `tests`, `Backend/supabase` no se usan para modificar; rollback no se afirma revisado.
- Frontend sólo lectura: `AgentRecommendationService`, `AppConfig`, `ApiConfigService`, `URL_BACKEND.md`, `OutfitResultsViewModel`, `OutfitGenerationViewModel`, `GarmentService`, `StyleMatePhoto`, `HistoryService`, `SupabaseHistoryRemote`, `MakeupProductService`, `MakeupPhotoStore`, `Disponibilidad`, `Garment`, `PreparedPhoto`, `PhotoValidator`, `MagicBytesPhotoValidator`, `PhotoPickerPort`, `applyCrop`, `CropRect`, `PhotoCompressor`, `LocalBackgroundRemoval`, `ApiConfigService`.
- Skills reales cargadas con la herramienta `skill` **después** de leer `AGENTS.md`, `docs/orquestacion/README.md`, tarjeta y fuentes DERCAS: `nodejs-backend-patterns`, `supabase`. Se respeta «Adaptación StyleMate»: JavaScript + Express, JavaScript propio IA, Supabase Auth/JWT + RLS/Storage, sin tecnología nueva, sin TypeScript/Fastify/bcrypt/MongoDB/Redis/MCP remoto, sin migración, sin `service_role`.
- Skill `supabase` advierte sobre documentación actual; no se aplica aquí cambio de Supabase ni se consulta MCP remoto sin autorización. No se usa la sugerencia de proveedor IA o servicio adicional.

### DERCAS

- Se confirma que `DERCAS_StyleMate_Viviana_Vera_v1.pdf` existe en la raíz documental, 67 páginas según extracción suministrada, y no se modifica.
- El modelo no soporta entrada PDF (`read` respondió que no puede leer PDF); no se afirma una lectura visual del PDF. Conforme a la tarjeta se leyó la extracción existente **sin editarla**: `.opencode/tmp/DERCAS_texto.txt`.
- Se revisaron **§7 IA**, especialmente 7.1–7.10, **§8 arquitectura** 8.1–8.7, **§9 persistencia** 9.1–9.5, **§10 API** 10.1–10.6, **§11 RNF**, **§13 CP**, **§14 CA-G**, **§15 seguridad/exclusiones**, y arquitectura de tres capas Flutter → Node/Express + agente → Supabase Auth/PostgreSQL RLS/Storage privado; Open-Meteo opcional; `node-vibrant` sólo color; no proveedor generativo pago. El diagrama de arquitectura se revisa mediante su texto extraído, no mediante PDF renderizado.
- **`agent.md` no está disponible** en la inspección inicial y no se inventa contenido. **TASK-095 no se lee ni se usa**. La ampliación administrativa no aplica; no hay AdminWeb, RF-801…812, RN-26…33, RNF-32…36, CP-73…92 ni CA-G11…15.

### Git y seguridad

- `Backend` es repositorio `main`; remoto `origin` apunta al backend proporcionado; no se toca remoto. Raíz documental no es Git. Cambios previos/no rastreados se conservan; no hay staging, commit, push, clonado, init, reset ni limpieza.
- `git status --short` antes muestra únicamente no rastreados preexistentes; al cierre se añaden únicamente las rutas autorizadas. `git diff --check` no emite hallazgos. No hay `git diff` de archivos rastreados porque no hay cambios `src`.
- No se lee `.env`, `Backend/.env`, `Frontend/.env`, claves, tokens, secretos, fotos privadas ni datos reales; no se imprimen valores. `.env.example` seguro se leyó y contiene marcadores vacíos. No se crea `.env`. No se registra `Authorization`, `STYLEMATE_JWT`, `SUPABASE_*`, `service_role`, claves Supabase, URLs firmadas, `foto_path` privado ni PII.
- No se usa `service_role`; no se añade credencial. No se accede a Supabase MCP/remoto/schema/RLS/Storage; no se aplica migración; no hay datos destructivos.
- `Backend/src/middlewares/errorHandler.js` no expone mensaje/stack en respuesta; historial/maquillaje no registran el error original. Se identifica como riesgo pendiente que `errorHandler` hace `console.error(..., err)` crudo interno; no se inspeccionan logs de producción ni se imprimen secretos. No se cambia porque no hay causa reproducida y no se puede verificar despliegue; ORQ debe decidir si añadir redacción de logs, sin alterar API.
- `Backend/scripts/verify-agent.mjs` **no se ejecuta**: llama a `recommend`, `feedback` y `preferences/reset`, y `feedback` puede persistir/aprender; no es prueba read-only segura. No se usa su `STYLEMATE_JWT`.
- No se corren scripts SQL, `npm install`, `npx`, Supabase CLI, `git add`, `git commit`, `git push`, Railway redeploy ni comandos destructivos. El `npm test` revisado sólo ejecuta `node --test`; soportes no tienen `child_process`, red real ni credenciales.

## 2. Requisitos aplicables

**Sin cambio de alcance ni contrato.** No se marca `CA-G01…CA-G10` como aceptado globalmente; sólo se reportan evidencias parciales de backend.

### RF

- **M1 propiedad/seguridad:** `RF-101`, `RF-102`, `RF-103`, `RF-104`, `RF-105`, `RF-111`, `RF-112`; la verificación relevante se reutiliza, no se reimplementa auth.
- **M2 fotos/manual/disponibilidad:** `RF-201`, `RF-202`, `RF-203`, `RF-204`, `RF-205`, `RF-206`, `RF-207`, `RF-208`, `RF-209`, `RF-210`, `RF-211`, `RF-212`, `RF-216`, `RF-217`, `RF-218`, `RF-219`, `RF-220`, `RF-221`, `RF-222`. Backend no añade clasificación IA ni Storage nuevo.
- **M3 IA:** `RF-301`, `RF-302`, `RF-303`, `RF-304`, `RF-305`, `RF-306`, `RF-307`, `RF-308`, `RF-309`, `RF-310`, `RF-311`, `RF-312`, `RF-313`, `RF-314`, `RF-315`, `RF-316`, `RF-317`, `RF-318`, `RF-319`, `RF-320`, `RF-321`, `RF-322`, `RF-323`, `RF-324`, `RF-325`, `RF-326`, `RF-327`, `RF-328`. La generación no guarda; guardar/planificar/usar son acciones distintas. `apply` no tiene efectos.
- **M4:** `RF-401`, `RF-402`, `RF-403`, `RF-404`, `RF-405`, `RF-406`, `RF-407`.
- **M5:** `RF-501`, `RF-502`, `RF-503`, `RF-504`, `RF-505`, `RF-506`, `RF-507`; contrato v7 preservado. Productos propios sólo con `incluirMaquillaje=true` **y** `usarMaquillajePropio=true`. `makeup-photos` sólo lectura/código cliente; no se afirma esquema Storage real.
- **M6:** `RF-601`, `RF-602`, `RF-603`, `RF-604`, `RF-605`, `RF-606`, `RF-607`, `RF-608`, `RF-609`, `RF-610`, `RF-611`, `RF-612`.
- **M7:** `RF-701`, `RF-702`, `RF-703`, `RF-704`, `RF-705`, `RF-706`, `RF-707`, `RF-708`, `RF-709`, `RF-710`, `RF-711`.
- No se añade ni quita ninguno de los 99 RF M1–M7; no se toca scope administrativo.

### RN / RNF / proceso

- **RN relevantes:** `RN-01` propiedad/JWT; `RN-02`; `RN-03` foto obligatoria; `RN-04` manual; `RN-05` color sugerido editable; `RN-06` conjunto base; `RN-07` compatibilidad dura; `RN-08` complementos opcionales; `RN-09` calzado; `RN-10` inventario real; `RN-11` guardado/plan/uso distintos; `RN-12` métrica confiable; `RN-13` histórico; `RN-14/RN-15` repetición/fecha civil; `RN-16`; `RN-17` maquillaje opcional; `RN-18`; `RN-19` disponible + no archivada; `RN-20` ancla inmutable; `RN-21` sustitución localizada; `RN-22` seguridad antes de preferencia; `RN-23` feedback propio/idempotente; `RN-24` aprendizaje acotado/reversible; `RN-25` analítica integrada. No se modifican reglas.
- **RNF relevantes:** `RNF-01…RNF-06`; `RNF-07` rendimiento; `RNF-08` imagen; `RNF-09` accesibilidad; `RNF-11` consistencia; `RNF-12` integridad/dedup; `RNF-13` sin PII; `RNF-14` mantenibilidad; `RNF-15` pruebas; `RNF-18…RNF-24`; `RNF-26 IA genuina`, `RNF-27 IA explicable`, `RNF-28 IA aislada`, `RNF-29 IA eficiente`, `RNF-30`, `RNF-31`. En esta tarea backend se verifican subconjuntos; no se afirma aceptación Android/RLS real.
- **Proceso/aceptación:** `RNF-11`, `RNF-14`, `RNF-15`, `RNF-22`, `RNF-23`, `CA-G02`, `CA-G08`; revisión sin exclusiones nuevas. `CA-G01`, `CA-G03`, `CA-G04`, `CA-G05`, `CA-G06`, `CA-G07`, `CA-G09`, `CA-G10` sólo tienen evidencia sintética/backend parcial; `CA-G01` no se declara Android, `CA-G03/04/07` no se declaran RLS/SQL real, `CA-G09` no se declara persistencia remota real.

### CP pendientes / evidencia sintética

- **No se ejecuta ningún CP físico ni formal completo**, no se declara `CP-01…CP-72` aprobado. No hay JWT real, cuenta autorizada, inventario TASK-096, usuario/fecha concreta, Android, Supabase real ni registros TASK-096.
- Pruebas sintéticas relevantes: `CP-18…CP-32` IA/M4, `CP-33…CP-36` M5, `CP-37…CP-43` M6, `CP-44…CP-50` M7, `CP-51` aislamiento, `CP-52` sólo baseline estructural (no benchmark p95), `CP-54`, `CP-55`, `CP-56`, `CP-58`, `CP-59`, `CP-60`, `CP-61…CP-72`, `CP-08…CP-17` y `CP-01…CP-07`. CP-53 no tiene Android; CP-57 no verifica Storage real; CP-10 no verifica subida real; CP-72 no inspecciona datos persistentes remotos. No se convierte un test nuevo en CP formal.
- `CP-65`, `CP-66`, `CP-67`, `CP-69`, `CP-70`, `CP-71`, `CP-72` tienen evidencia sintética/regresión existente y nueva donde se cita; no prueban SQL transaccional remoto ni RLS real.
- `CP-38` simula concurrencia y depende de `UNIQUE` del esquema propuesto; no se prueba dos peticiones HTTP reales contra Supabase. `CP-39…CP-43` no prueban persistencia remota. `CP-49`, `CP-50` usan eventos sintéticos. `CP-43` synthetic no borra registros reales.
- **Caso 1 dic 2026:** `historyDates` y `task096.history.test.js` verifican `2026-12-01`, rango inclusivo, `America/Guayaquil`, `America` UTC-05 sin DST, `hoyCivilEcuador(new Date('2026-12-02T03:59:59Z'))='2026-12-01'`, `...T05:00:00Z='2026-12-02'`, no UTC shift, plan existente recuperable, no uso creado. La baseline `task094` también comprueba las dos instantes. **No se consulta una cuenta real ni se crea un plan real para retrodatar.** Un plan **nuevo** para `2026-12-01` con `hoy=2026-12-02` se rechaza por `FECHA_FUTURA`, conforme DERCAS; recuperar uno ya existente no lo rechaza. Ninguna fecha se cambia.
- `America/Guayaquil` es UTC-05 continental, sin DST; `hoy` explícito del dispositivo tiene prioridad; no se construyen fechas civiles con `toISOString()`. `outfit_plans`, `outfit_usage_events`, `saved_outfits`, `saved_outfit_items`, `wear_events`: actual backend usa `outfit_plans`, `outfit_usage_events`, `saved_outfits`, `saved_outfit_items`; **`wear_events`/`client_action_id` de DERCAS no son nombres del contrato v4 actual**; uso actual `outfit_usage_events` + `solicitudId`. No se migra. Planificado no es usado.

## 3. Diagnóstico extremo a extremo — hechos comprobados vs inferencia

### A. IA real

#### A.1 Proveedor actual (hecho comprobado)

1. DERCAS exige **agente propio Node.js**, JavaScript, reglas duras + pesos adaptativos por cuenta, sin modelo generativo pago ni proveedor externo. No se selecciona otro proveedor.
2. `createOrchestrator` usa `preferences.model`, `makeup.model`, `createTools`; no importa SDK de IA externa; no hay `OPENAI`, `ANTHROPIC`, `GEMINI`, `AZURE_OPENAI`, proveedor de chat ni llamada `fetch` a servicio IA. `trazabilidad.sinApiExterna=true`. `modeloVersion='v1'`; `model.MODEL_VERSION='v1'`. El `tipo` dice literalmente «Orquestación determinista con pesos personales; no es un modelo generativo entrenado». La explicación también dice «no un modelo generativo entrenado».
3. El flujo implementado es `getInventory` → `evaluateCandidate` → `getPreferences` → `rankingScore` → `composeProposal` → `assessProposal`/dedup → opcional M5 → `logDecision`. `tools.logDecision` escribe `agent_decision_log`, no llama a proveedor. `model.applyFeedback` actualiza pesos `estilo/color/ocasion/clima`, acotados `[-1,+1]`, `FEEDBACK_STEP=0.25`, `MAX_WEIGHT_KEYS=40`, `sanitizeWeights`, versión `v1`, reset y recalculo. No se inventa modelo externo.
4. **No se exige credencial inexistente.** `isSupabaseConfigured` sólo exige `SUPABASE_URL` + `SUPABASE_ANON_KEY`; JWT de usuario por `Authorization`. `SUPABASE_SERVICE_ROLE_KEY`, si existe, se lee como compatibilidad en `env.js` pero **ningún servicio lo consulta** y no es obligatorio. `defaultClientFactory`, history, makeup y stats usan `SUPABASE_ANON_KEY` + `Bearer <jwt>`, no `service_role`. No hay `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `AI_API_KEY`, `GEMINI_API_KEY`, token IA externo ni clave de proveedor. `STYLEMATE_JWT` sólo es input opcional del script no ejecutado; en shell `STYLEMATE_JWT_present=false`. No se imprimen valores ni se lee `.env`.
5. `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `PORT`, `NODE_ENV`, `CORS_ORIGIN`, `RATE_LIMIT_*`, `AGENT_RATE_RECOMMEND`, `AGENT_RATE_FEEDBACK`, `AGENT_RATE_WINDOW_MINUTES`, `SUPABASE_SERVICE_ROLE_KEY` (no usada), `SM_API_BASE`, `STYLEMATE_JWT` (script), `API_BASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `AUTH_REDIRECT_URL`, `SM_SHOW_SOURCE`, `kDebugMode` Flutter son los nombres seguros pertinentes. `.env.example` no contiene valores reales. No se lista secreto alguno.
6. `Open-Meteo` es opcional M3 y no recibe fotos ni identidad; no es IA. `node-vibrant` es color local, no categoría. No se consulta Open-Meteo en backend `recommend`. Maquillaje es motor determinista M5, no reconocimiento facial.

#### A.2 Railway / URL Frontend / método / timeout / auth / respuesta

1. **Servicio existente, no nuevo:** `zooming-motivation/perfect-charisma/production`; base `https://perfect-charisma-production.up.railway.app`, `/api/v1`. Frontend producción usa `AppConfig.produccionApiBaseUrl` exactamente esa URL, host sin `/api/v1`, sin barra final, `API_BASE_URL` override, `ApiConfigService`. `docs/frontend/URL_BACKEND.md`. No `local`, no localhost/10.0.2.2 en release, no servicio nuevo.
2. **Método real:** `POST /api/v1/agent/recommend`, no GET. `Content-Type: application/json`, `Accept: application/json`, `Authorization: Bearer <JWT>`, body `{ "contexto": { ... } }`. No `userId`, `user_id`, `tonoPiel`, `tono_piel`; propietario `req.userId` de `Supabase Auth.getUser(accessToken)`, `sub`/user id resultante; body no autoridad. `recommendSchema` rechaza propietario top-level y `contexto` no acepta tono piel; `applySchema` estricto.
3. `GET /api/v1/health` público exacto `{"status":"ok","servicio":"StyleMate"}`. `/api/v1` health no requiere JWT; recommend sí. 401 `TOKEN_MISSING`, 401 `TOKEN_INVALID`, 503 `AUTH_UNAVAILABLE`, 503 `SUPABASE_UNAVAILABLE`, 400 `VALIDATION_ERROR`, 409 `AGENT_PROPOSAL_INVALID`, 429 `RATE_LIMITED`, 500 `AGENT_OUTPUT_INVALID`/`INTERNAL_ERROR`, 503 `SERVICIO...` sólo actual contrato; no stacks. Rate limiting por usuario verificado (IP sólo si no hay user; no ocurre tras JWT), `Retry-After`/`RateLimit-*`.
4. **Frontend:** `recommendPath='/api/v1/agent/recommend'`, `requestTimeout=Duration(seconds:20)`, no retry automático; JWT `Supabase.instance.client.auth.currentSession?.accessToken`; no token storage propio; `baseUrl` real. Timeout/red/esquema vacío y error HTTP separados internamente, pero **la capa visual degrada a motor local**, `origenEsAgente=false`, no lo presenta como IA backend. `AgentRecommendation.fromJson` exige `data.propuestas` lista; `null` si vacía; no convierte error en propuesta. `usable=false`, `estado=sin-combinacion-valida`, `faltantes/incompatibles` se conservan; no se inventa. `modeloVersion`, `trazabilidad`, `maquillaje` no deben confundirse con `model_version`/`request_id` DERCAS. Frontend no se modifica.
5. **Red / timeout / logs:** no se fuerza fallo de red, no se leen logs privados, no se imprimen tokens ni request headers. El código `AgentRecommendationService` no registra cuerpo; history/makeup no registran error original; `tools.execute` convierte fallo Supabase a `SUPABASE_UNAVAILABLE` sin URL/JWT. `errorHandler` no expone error en respuesta, pero riesgo de logging crudo anotado arriba. `SUPABASE_UNAVAILABLE` no prueba causa exacta (tabla/RLS/red/esquema); sin acceso no se diagnostica Supabase real. No se atribuye la falta de IA autenticada a Flutter sin evidencia backend autenticada.
6. `scripts/verify-agent.mjs` usa `POST`, `SM_API_BASE`, `STYLEMATE_JWT`, no imprime token/header, pero **no se usa** porque ejecuta `feedback` + `reset`. La prueba segura realizada es sólo `POST recommend` sin JWT + health. No se infiere éxito con 401.

#### A.3 Prueba remota real ejecutada (sin secretos)

Comando Node inline, cwd `Backend`, timeout 20 s por sonda, `Promise.allSettled`; **no** `scripts/verify-agent.mjs`; no JWT; no imprime body de recommend ni identidad:

```text
GET https://perfect-charisma-production.up.railway.app/api/v1/health
→ 200 JSON exacto {"status":"ok","servicio":"StyleMate"}; ~5283 ms en esta ejecución

POST https://perfect-charisma-production.up.railway.app/api/v1/agent/recommend
body {"contexto":{}}
→ 401 JSON error.code="TOKEN_MISSING"; ~5763 ms en esta ejecución
```

- Shell seguro `STYLEMATE_JWT_present=false`, `SM_API_BASE_present=false`.
- 401 sin JWT **no es prueba de IA**, **no es prueba de Supabase/RLS** y **no se oculta error**. No se dispone de JWT real autorizado; no se lee token de `.env`, no se crea cuenta ni login; no se prueba `getUser` remoto. No se reclama recomendación remota válida ni `CA-G09`.
- **No se afirma IA real** sólo por health, por código, por 401, por fallback Flutter, por pruebas sintéticas ni por comentarios. Hecho verificado local: una **generación real backend** sobre inventario sintético propio produce `propuestas` completas + `usable=true` + `estado=propuestas-validas` + `trazabilidad`, **no** integración real autenticada con Supabase/Flutter. Falta acceso usuario/JWT + datos reales + respuesta remota 200 + respuesta válida + integración FE + Android para cerrar A.
- **No hay fallback local como prueba de IA real.** Frontend mantiene fallback por diseño pero no cuenta como respuesta backend. No se cambia texto ni se oculta error; no se edita Frontend. ORQ debe distinguir backend real vs motor local y, si exige cambiar fallback/textos, abrir contrato FE aparte.

#### A.4 Inventario propio y filtros duros (hecho comprobado + prueba sintética)

- `getInventory`: `garments.select('*')`, `eq('user_id', owner)`, `eq('activa', true)`; local `activa===true`, id real no vacío, `user_id` si presente coincide con owner. RLS + JWT + filtro explícito. `getInventory` no acepta identidad alternativa; `createTools` `assertOwner`, `applySchema` prohibida. Nunca inventa prenda, foto, accesorio, cartera, chaqueta, calzado ni rol.
- `model.isAvailable` excluye `disponible=false`, `disponibilidad=false`, `activa=false`, estados `lavanderia`, `prestada`, `guardada...`, `guardada_temporada`, `dado de baja`, `danado`, `no disponible`, `archivada`, etc.; `evaluateCandidate` exige `activa===true` y disponible. `getInventory` SQL filtra `activa`, `evaluateCandidate` y `assessProposal` vuelven a filtrar. **RN-19 no depende de preferencia.** No se puede sustituir `guardada_temporada`, `lavanderia`, `prestada`, inactiva, ajena o no real.
- `evaluateCandidate` rechaza prenda malformada/sin id, otra cuenta, inactiva, no disponible; hard `ocasion` + `ocasiones`, `clima`, `estilo` + `estilos`, `color` (`color`,`color_id`,`colores`,`color_dominante`), `patron`, `rol`, `tipoCalzado`, `tipoCartera`; `criterioTokens` exacto normalizado; ausencia de metadato es neutral, no se rellena. `matchesField` tiene comparación parcial para `tipoCartera`/aprendizaje, no se usa para `matchesAny` duro; `tipoCalzado` exacto. Alias sólo documentados `diario→salida-casual`, `deporte→salida-casual`, `lluvioso→lluvia`; `universidad` no se asimila. `PREFERENCIA` sólo ordena tras filtros.
- **Limitación de incompletos:** `validarConjuntoEstructural` comprueba roles/IDs, no inventa ni revalida por sí mismo que `photo_path`, `nombre_etiqueta`, `color`, `estilo`, `climate/occasion`, tags no vacíos. Backend confía en integridad de `garments` + RLS y exige `activa`, no exige localmente `photo_path`. **No se puede demostrar remoto RN-03/CA-G04.** Un outfit incompleto o incompatible no es `usable`; `recommend` devuelve `[]`, `sin-combinacion-valida`, `faltantes`, `explicacion`, **nunca `usable=true` parcial**; `revalidateProposal` lanza `AGENT_PROPOSAL_INVALID` 409 y no guarda/registra uso. `faltantes` actual es `['combinacion-valida']`, no lista exhaustiva DERCAS `NO_COMPATIBLE_OUTFIT`; no se cambia contrato. `apply` no rellena ni guarda.
- Roles reales `superior`, `inferior`, `vestido`, `calzado`, `chaqueta`, `accesorio`, `cartera`. `vestido` + calzado vs `superior` + `inferior` + calzado; no dos inferior; no dos `superior`; un calzado; sin duplicado `garment_id`; `prendasActuales` únicos y propios para swap. `falda`, `shorts`, subtipo no crea rol extra. `calzado` tipo `tenis`, `tacones`, `sandalias`, `botas`, `mocasines`, `otro`, alias; si se exige `tacones`, sólo calzado compatible `tacones`; no silenciosamente cambiar a `tenis`, `botas`, `sandalias`. Si no hay shoe `[]`. Maquillaje/accesorios no pueden sustituir base.
- **Salida actual preservada:** `propuestas[]`, cada `propuestaIds`, `razones`, `explicacion`, `confianza`, `usable`; `usable`, `estado`, `faltantes`, `explicacion`, `modeloVersion`, `trazabilidad`, opcional `maquillaje`. `request_id`, `rules_version`, `model_version`, `run_id`, `anchor_id`, `alternatives`, `score` DERCAS no se añaden; actual `trazabilidad.decisionId`, `trazabilidad.reglasVersion`, `propuestaIds`, `modeloVersion`. No se cambian claves. No se añade `NO_COMPATIBLE_OUTFIT` ni texto.
- `recommend` no `try/catch` parcial por propuesta; cualquier `AgentToolError` (`AGENT_OUTPUT_INVALID`, `AGENT_IDENTITY_INVALID`, `SUPABASE_UNAVAILABLE`, incl. `logDecision`) falla respuesta, **no devuelve una propuesta incompleta ni fallback backend**. `getSkinTone` y `listMakeupProducts` M5 opcional degradan seguro; `getRepetitionThreshold` tiene fallback 7; **feedback no se oculta**. `logDecision` fallo es 503, no falso éxito. `getInventory`/`getPreferences` fallo es 503. `RF-327`/`CP-70` safe adaptive fallback **no es fallback a proveedor externo ni cambia duros**; aquí `logDecision` fallo no hace ranking básico silencioso. No se oculta error.

#### A.5 Ancla / swap / revalidación / no duplicados

- `contexto.ancla` id real own active available hard; `ancla` conservada en cada propuesta y `assessProposal`; si ancla no elegible `anclaValida=false`, `[]`, `sin-combinacion-valida`, no parcial. `RN-20`. No se quita ancla con `incluirChaqueta=false` ni swap; no se infiere `ancla` desde `prendaId`. Flutter `ancla` propia; no se edita.
- `modo=cambiar`, `prendaId` obligatorio, `prendasActuales` máx 12, `prendaId` en original si lista no vacía, no sustituir ancla, no duplicados. Cambia exclusivamente `prendaId`; resto IDs/roles/accesorios/contexto preservado; candidato otro real own active available mismo `rolPrincipal`, no original ni otro original, subcategoria accesorio si hay, shoe type si aplica, mismas hard rules; `maxAccesorios` no reañade; no ancla extra. `esSustitucionUnica` y `revalidateProposal.cambio`. Si no hay reemplazo `[]`/no aplicar, no conjunto intacto inventado. `apply` vuelve a leer inventario actual con mismo JWT, revalida `propuestaIds`, `contexto`, duros, ancla/swap; `revalidada=true`, `efectos={outfitGuardado:false,planCreado:false,usoRegistrado:false}`; no escritura. Prenda retirada entre recommend/apply →409.
- `composeProposal` valida IDs contra inventario, `assessProposal`, firma canónica ordenada `propuestaIds.slice().sort().join('|')`, `Set`, dedup; no múltiples alternativas falsas. `MAX_PROPUESTAS=5`, default `maxPropuestas=3`, DERCAS máx3 pero contrato actual permite 5; no se cambia. `logDecision` `propuesta_ids` IDs reales únicos, no fotos/coordenadas/JWT, no eventos duplicados. No se declara orden remoto real.

### B. Fotos privadas / Storage / Railway / Flutter

**Hechos comprobados:**

1. Backend `app.js` **no monta CRUD `/garments` ni Storage**; sólo `POST /api/v1/garments/dominant-color`. Garment foto Storage actual es cliente Flutter Supabase, no servidor Express. `Backend` no tiene `garment-photos`, `makeup-photos`, `createSignedUrl`, `service_role`, bucket público ni upload Storage. `node-vibrant` `POST dominant-color` analiza bytes JPG/PNG en memoria, máx10 MB, dimensión máx200, timeout8s, magic/integridad; no Storage, no persistencia, no `user_id` body, no service role; 401 sin JWT; entrada corrupta 200 `color_id=null`, no falsa detección. `color` no cambia `photo_path` ni ficha. Corrección manual no se toca.
2. **Fotos de prenda:** `Garment.storageBucket='garment-photos'`; Supabase Storage privado según código/DERCAS, no se verifica `public=false` remoto. `SupabaseGarmentRemote` usa sesión SDK, no token manual, no `service_role`. Path `<uid>/<timestamp-random>.<ext>`, no upsert, `photo_path` separado de `PreparedPhoto.signedUrl`. `RF-205/RF-222`, `photo_path` no URL fija. `user_id` ficha = session uid + RLS; `listMine.eq user_id`, update `id+user_id`; no `user_id` body authority. Foto opcional para maquillaje independiente.
3. Format `jpg`,`jpeg`,`png`, MIME `image/jpeg`/`image/png`, `crop` + validación `photo_validator`, `photo_picker`, `photo_crop`, `photo_compressor`, `background_removal`, 10 MB color; sin recorte/upload completo real en esta tarea. `RF-204/218`, `RNF-30`. No se afirma foto inexistente/no coherente remota.
4. **URLs firmadas / renovación / caché:** `createSignedUrl`, no `getPublicUrl`, no URL permanente; `photo_path` no se entrega a UI normal. `garment-photos` TTL `signedUrlTtlSeconds=3600`, `DefaultGarmentService` `signedUrlTtlSeconds=3600`; history `signedUrlTtlSeconds=3600`; `refreshPhotoUrls` vuelve a crear URL; `listMine` recrea; history `_urlsPara`; `history` no raw `photo_path`; `StyleMatePhoto` recibe URL firmada; `CachedNetworkImage` `cacheWidth=512`, mem/disk cache `maxWidthDiskCache`, no `service_role`. `makeup-photos` `MakeupPhotoStore.ttlSeconds=3600`, signed URL `expiresInSeconds`, no raw path UI, no upsert, `<uid>/...`, `jpg/jpeg/png`. No se emite token fijo. **Renovación no equivale a autorización**; RLS/Storage real no probado.
5. **Errores / no fake:** listMine foto inválida/ausente → `photoUrl=null`, no borra prenda; `refreshPhotoUrls` si falla conserva previa; history miniatura omite; `StyleMatePhoto` placeholder/fallback no inventa foto; foto original corrupta no se recupera; `mapGarmentUploadError`, `removeStoredPhoto` compensación, no record incoherente, no `upsert`, no `remove` histórico de foto salvo flujo compensación real; `makeup` no borra fila/foto; `RF-211` `activa=false`, histórico no relee prenda. `refreshPhotoUrls` conserva `photoUrl` previa si renovación falla (puede estar expirada; fallback visible, no éxito falso). No se cambia `photo_path`/`garment` en esta tarea.
6. **RLS/Storage pendiente:** código `garment-photos` y `makeup-photos`, path por `uid`, JWT; `Backend/supabase` local no contiene migración de bucket ni policy Storage de prenda; migración maquillaje dice `no se crea bucket; política privada separada`. No hay inspección real `storage.buckets`, `storage.objects`, `information_schema`, RLS `garments`, `makeup_products`, `auth.uid()`, no acceso remoto. No se afirma `CP-10/57`, `CA-G03/04`, `RNF-02`, `RNF-08`, `RNF-30` realmente verificados. `makeup-photos` no se crea.
7. **Railway fotos:** `Railway` no recibe `service_role`; `app` no proxy Storage; `ApiConfigService` base sólo host `/api/v1`, sin `/api/v1` duplicado; `garment-photos` URLs firmadas por Supabase no por Railway; `PORT` real Railway; HTTPS host. No se verifica foto real Railway+Android; no hay acceso usuario. `Frontend` error `errorWidget`, `GarmentServiceException`, no error técnico sin redactar; no se edita Frontend. No se afirma Storage/Android funcional.

**Inferencia / pendiente:** si Android muestra hueco, causas posibles son sesión vencida, `photo_path` inexistente, objeto Storage ausente, path RLS, URL firmada expirada y no renovada, caché con URL vieja, MIME/formato, Railway no relevante para foto. **No hay evidencia remota para elegir una**; no se cambia servidor Backend porque no hay causa backend encontrada. ORQ+FE deben reproducir con cuenta sintética y revisar logs Storage sin secretos. No se afirma que no haya bug visual Android.

### C. Historial

**Hechos comprobados:**

- `app.use('/api/v1/history', historyRoutes)`. Real rutas `GET /api/v1/history/outfits`, `GET .../outfits/:id`, `POST .../usage`, `PATCH .../usage/:id`, `DELETE .../usage/:id`, `GET .../repetition`, `GET/POST .../plans`, `PATCH /api/v1/history/plans/:id`, `DELETE .../plans/:id`. **No se añade `GET /api/v1/history` ni `/calendar`**; actual FE usa `/history`. `DELETE` no borra guardados; plans `cancel` no borra `saved_outfits` ni eventos. No se borra historial. DERCAS §10 `/calendar`, `wear_events`, `outfit_usage_events` nombres divergentes se reportan sin cambio.
- JWT `requireSupabaseJwt`; `req.userId` owner; `createHistoryPort` `Bearer` + `eq user_id`; `getSavedOutfit` verifica owner; `update/delete` owner; `ownerForbidden`, strict; IDs route tratados; no `userId` body; `Promise.all` sólo datos propios. `history` 503 sin error original, 404 no existencia privada, 400/409. `saved_outfits`, `saved_outfit_items`, `outfit_usage_events`, `outfit_plans`, `profiles`. A/B sintético no remoto RLS.
- `listarOutfits`: `saved_outfits(*,saved_outfit_items(*))`, todos los `outfit_usage_events` en una query, todos `outfit_plans`, eventos por `outfit_id`, `mapearEvento`, `mapearPlan`, `miniaturaIds`, `eventos` todos, no sólo último; `estado` usado si evento, planificado si no uso + plan, guardado; `planes`,`planesDetalle`,`ultimoUso`,`firmaPrendas`,`garmentIds`,`creadoEn`. No `undefined` forzado por backend para campos requeridos; valores no inventados; `null` honesto. `planes.creadoEn` no se garantiza output aunque modelo lo permita opcional; no se cambia.
- `detalleOutfit`: obtiene `saved_outfit`, eventos y planes; 404 si no saved + no evento + no plan; `id`,`fechaCreacion`,`ocasion`,`clima`,`estilo`,`items` `{id,garmentId,rol,posicion,subtipo}`,`criterios`,`sugerencias` (incl. maquillaje histórico),`planes`,`usos`,`eventos`,`resumen`. `mapearEvento` `{id,outfitId,fechaUso,firmaPrendas,garmentIds,creadoEn}`; `creadoEn` de `creado_en`/`created_at`. `snapshotDesdeOutfit` snapshot real `items`,`criterios`,`sugerencias`,`ocasion`,`clima`,`estilo`,`fechaSeleccionada`,`fechaCreacion`,`solicitudId`; `snapshotPersistido` recupera `firma_prendas`,`garment_ids`,`metadatos`; `itemsDeSnapshot`; histórico no se reescribe; archivar/prenda borrada no rompe; `PATCH usage` sólo fecha, `PATCH plans` sólo fecha; `RF-612`.
- `mapearEvento` **no expone `metadatos` en cada evento `eventos`**; la reconstrucción usa el raw snapshot interno; no se afirma `undefined`, no se cambia respuesta. `DetalleHistorial` Flutter separa `items`, `sugerencias`, `eventos`; no `undefined` FE. `itemsDelOutfit` filtra `garmentId+rol`; incompletos no usable para evento/plan. No hay saved inventado.
- `firmaDeItems` real `rol:garmentId:posicion`, `garmentIds` real, `snapshot` no inventa; `savedGarmentIds`; `garmentIds` opcional restringe sólo ids guardados; `firmaPrendas` no sobrescribe; stats filtra unknown. No duplicados. `RF-612`, `RNF-12`.
- Fotos no forman parte `miniaturaIds`; FE añade URLs firmadas; no `photo_path` backend M6; no acceso cruzado; no se declara Storage real.
- `hoy` validación, `esFechaCivil`, `ordinalCivil` Hinnant, `hoyCivilEcuador`, `America/Guayaquil`, `UTC-05`, no `Date` para civil, no `toISOString`, no shift. `created_at/creado_en` UTC auditoría separada. `listarPlanes` filtra `desde/hasta` inclusivo sin reordenar fecha. `mapear` no cambia fecha.
- **Pendiente remoto:** esquema/políticas reales, persistencia tras reinicio, SQL no ejecutado, no acceso `information_schema`, no verificar `outfit_usage_events` real, no `CP-37…43` real. No se inventa detalle, no se borra registro. `deshacerUso`/`deleteUsageEvent` no comprueba filas afectadas y puede responder `eliminado=true` si no hay fila, pero no modifica datos ajenos ni inventa; stats no cambian. No se corrige porque requeriría cambiar contrato/observable. `deletePlan` análogo. ORQ debe decidir si exige 404.

### D. Calendario completo

- Plan saved + `outfit_plans` real; `crearPlan` futura estricta (`fecha>hoy`), no past create, no retroactivo; `moverPlan` futura, no fecha inventada; `cancelarPlan`; `solicitudId` idempotencia + `UNIQUE(user_id,outfit_id,fecha)` propuesto + race check; no uso; `listarPlanes`; `planned` no `eventosUso`; `RN-11`, `CA-G06`, `CP-39…41`. `saved_outfits` no borra; plans no generan fotos ni uso.
- `hoy` device Ecuador, no server UTC; no `toISOString`; `2026-12-01` `hoyCivilEcuador` etc. `GET plans` no `hoy`; stats `hasta<=hoy`. `planificado` no `usado`; `usado` no `planificado` automático. No cache remoto en Backend; no eventos ficticios. `GET /history/outfits` lista todos; `GET plans` rango. No `calendar` separate. `stats` invalida no se ejecuta remoto.
- **Caso 1 dic 2026:** sintético verificado recuperación `plan-december-first`, `2026-12-01`, rango `desde=hasta=2026-12-01`, `America/Guayaquil`, sin eventos, sin cambiar fecha, sin acceso real. Existing baseline `task094` también. **No se afirma cuenta real TASK-096 ni plan real.** Nuevo plan `2026-12-01` con `hoy=2026-12-02` `FECHA_FUTURA`; no se retrodatación. FE no se verifica renderizado, no scope BE.

### E. Marcar usado / idempotencia / corrección / historial / estadísticas

- `POST history/usage`, no `POST outfits/:id/wear-events` actual; `outfitId`, `fechaUso`,`hoy`,`solicitudId`,`firmaPrendas`,`garmentIds`, saved outfit own + `CONJUNTO_INCOMPLETO`; no uso futuro, no saved/planned como usado, no evento duplicado. `exigirConjuntoCompleto`. `PATCH history/usage/:id`, `DELETE history/usage/:id`. No `client_action_id` nombre actual; `solicitudId`. `RF-603/604/610/611/612`, `RN-11/12`, `CP-38/42`, `RNF-12/21`.
- `createUsageEvent` previo por `solicitudId` + `outfit_id+fecha_uso`, race `23505`, retorna `duplicado=true`, no segundo uso; `UNIQUE(user_id,outfit_id,fecha_uso)` + `UNIQUE(user_id,(metadatos->>'solicitudId')) WHERE...` **en migración propuesta, no verificado remoto**. `solicitudId` no `client_action_id`; no se migra. Doble toque sintético `Promise.all` + retry `duplicado`. Misma `solicitudId` con fecha distinta → duplicate; misma fecha sin action id → duplicate; distinta fecha + distinta acción → evento distinto. `PATCH` no duplica snapshot; corrección duplicate `409`; `DELETE` removes only own; no fake success for double delete in stats, response caveat above. No datos borrados. `actualizado_en`.
- Eventos confirmados sólo, no plan, no saved, no feedback, no makeup. `saved_outfit_items`, snapshot no se reescribe. `history.listar...`, `eventos`, `usos`; stats `outfit_usage_events`. `corregirUso`, `deshacerUso` recalcula, `saved_outfit` intacto. No registros ficticios. No `wear_events` real ni `client_action_id`, no remote transaction proof.
- **Conflicto contractual DERCAS vs actual:** DERCAS §9 `wear_events`, `client_action_id UNIQUE`, §10 `/outfits/:id/wear-events`, actual backend/FE contract v4 `/history/usage`, `outfit_usage_events`,`solicitudId`, RF/action semantics. No se resuelve silenciosamente, no API/migración. ORQ si exige DERCAS literal. No afirmar `client_action_id` DB. Agent feedback idempotencia separada M3 no se confunde con uso M6.

### F. Maquillaje M5

- `app.use('/api/v1/makeup',makeupRoutes)`. `GET /api/v1/makeup/products`, `POST`, `PATCH /products/:id`, `DELETE /products/:id` **baja lógica** no borra; query `categoria`,`activa`; JWT; no `service_role`; `makeup_port` own + RLS propuesta; no user id body; no raw `foto_path` authority. `mapearProducto` output `id,categoria,nombre,color,color_hex,acabado,disponibilidad,tonos,fotoPath,activa,creadoEn,actualizadoEn`, sin owner; `fotoPath` opaco own path para FE firmar, no URL pública. No cambia v7.
- `makeup_products` `user_id`, category `labial`,`sombras`,`rubor`,`delineador`,`mascara`,`iluminador`,`base`,`otro`, `nombre`, `color`,`color_hex`,`acabado`,`disponibilidad disponible/no_disponible`,`tonos`,`foto_path`,`activa`, timestamps; `color_hex #RRGGBB`, límites; no inventar marca/producto. GET `activa` filter; `activa=false` baja independiente `no_disponible`. `listProducts` real filters `activa` si se pasa, not `disponibilidad` en management. **M5 own list separate:** `agent.tools.listMakeupProducts` own active available, category valid, id/nombre, no raw URLs, `fotoPath`, origen; no output invent.
- `incluirMaquillaje=false`/absent no `maquillaje`, no profile read, no `makeup_products`, no ranking/regression. `usarMaquillajePropio` default false. Own `tono_piel` optional `profiles.tono_piel`, own JWT; `prefiero-no-indicarlo`/unknown/no profile → `''`, general; no client `tonoPiel`, no facial/biometric/new data. `makeup` `RF-501` look `natural/elegante/noche`, `RF-502 labial`, `RF-503 sombras`, `RF-504` tone family, `RF-505`, `RF-506`, `RF-507`, general identified. `origen=propios/general`, `productos`, `reglas_version`, `general`, `consejo`, `labiales`,`sombras`, no `marca/tienda/precio/compra/medical`. M5 doesn't alter outfit/anchor/swap/ranking/feedback/`decisionId` base; `maquillaje_look/general` only logging, no `foto_path`. Product read error degrades general, not block outfit. No facial.
- `makeup-photos` private `<uid>/...`, `createSignedUrl`, `makeup-photos` no raw URL; **actual Storage policy/migration not verified**. Migración local says no bucket created; no `makeup-photos` Backend. `makeup` own product list no signed URL creation in backend. `mapearProducto` existing foto `fotoPath` no fake. `CP-33…36`, `CP-54`, `CP-72`, contrato v7 no aprobación Android real.
- **Academic note:** TASK-086 says own makeup products ampliation `AMM-01…04` but `AGENTS` says pending academic approval; current `migración` not applied and no remote check. TASK-096 says M5 RF-501…507 preserved; no new scope. No claim AdminWeb. No M5 regression `task090` baseline 309.

### G. Estadísticas M7

- `GET /api/v1/stats`, `/api/v1/stats/`, no `/statistics`; JWT; query strict `desde`,`hasta`,`hoy`,`dias=7|30|90`, no identity, `hasta<=hoy`, `desde<=hasta`, strict `YYYY-MM-DD`, no UTC; inclusive range, no preset+range. Default30 if no explicit range; `hoy` required if base unavailable. No cross-user.
- Same `createHistoryPort`, `listUsageEvents`,`listGarments`,`listSavedOutfits`,`listPlans`,`getProfile`, all owner; no second event system. `listPlans` no metrics; `getProfile` no metrics. `getRepetitionThreshold` no M7. no service role.
- `outfit_usage_events` only; `outfit_saved` not used; `outfit_plans` no use. `savedRelevantIds` complete saved outfit own. `eventosUso=eventos` real dedup id; no invented zeros in `eventosUso`; `estado=vacio` honest + real inventory counts. `prendasActuales` excludes `activa=false`/archived; `menosUsadas` includes own active zero usos. `usosPorPrenda` known garment ids only, no unknown invented. `usos` one per `garment_id` per event, dedup id. `categorias` one event per category; `estilos/ocasiones` event-level multi counts, plans not. `coloresRegistrados` vs `coloresUsados` separate; real color custom + `Estampado`, no invented. `outfitsGuardados`,`outfitsGuardadosRelevantes`,`outfitsUsadosDistintos`,`sinUsar`,`planificados`,`outfitsPlanificadosDistintos`,`rotacionPorcentaje`,`periodo`,`definiciones`,`inventarioIndependienteDelPeriodo`,`actualizadoEn`. `rotacion=used/relevant*100`, 0 if no relevant. `outfitsGuardadosRelevantes` only complete.
- Recalculo every request from real events, no persisted totals, no fake zero. `PATCH usage`/`DELETE` + undo changes next query; saved/plan no effect; no cache in Backend. `RF-701…711`, `RN-11/12`, `RNF-12/20/21`, `CA-G07`, `CP-44…50`. **Remote SQL/RLS and Android reconciliation not verified**; `actualizadoEn` server timestamp not cache invalidation proof. No `Power BI`. No stats output change.
- `statsFake` synthetic `eventoDirecto`, `outfitGuardado`, no physical CP; `task096.stats.test.js` verifies no duplicate, corrected/deleted recalculation, period, own A/B, saved/plan. `CP-49/50`, `CP-44…48` not formal real.

### H. Railway corrección / redeploy

- **Health + funcional remote noJWT done.** No backend source correction, no redeploy, no `railway` CLI, no logs, no secrets, no push, no new service, no env/permissions. **Railway real si redeploy no/no: NO REDEPLOY.** No health-only claim. No authorized remote JWT generation, no real affected endpoint `200`, no real persistence check. If real JWT authorized is provided, revalidate safe read-only synthetic `POST recommend` and health, no feedback/reset, then ORQ decides; no claim here.
- Existing Railway `start=node src/index.js`, `PORT`, `NODE_ENV`, `/api/v1`, no external IA. No local fallback as production. `Render`/`Fly` examples in code not scope. No `Railway` API keys read.

### I. Seguridad

- `requireSupabaseJwt` no token →401; `Supabase Auth.getUser`; token invalid→401; auth unavailable→503; no `user_metadata` authority; `req.userId`; no client `userId`; `ownerForbidden`; `assertOwner`; no service role; `SUPABASE_ANON_KEY` + JWT + RLS; no secrets output. No remote RLS proof. `JWT` not output; `Authorization` not logged; `agent_decision_log`,`preference_model`,`outfit_feedback`,`profiles`,`makeup`,`history` owner filters.
- `apply` no side effect; `getInventory` own; feedback owner; `getFeedback(owner)`, `getLatestDecision` own, `setDecisionFeedback` own, `deleteDecisions` own + `confirmacion=true`; `preferences/reset` own no confirm in actual contract; no admin scope. `getSkinTone` own; `listMakeupProducts` own; `makeup` own; history/stats own. `recommendation_run` own not new.
- Input validation `zod`, strict, max lengths, enum, no prototype arbitrary, `normalizeToken`, safe output; `model.sanitizeWeights`; `motivo` no hard filter; `comentario` no hard filter; no PII logs. No `service_role`, no migration, no runtime output/permission changes. `apply` `contexto` cannot pass alternative user. `ownerForbidden` body rejects. `GET stats` cannot `userId`. No frontend runtime modifications.
- **Rate limits:** recommend/feedback/reset/undo/clear/apply, `AGENT_RATE_*`, `RATE_LIMIT_*`, JWT before limiter, no `429` hidden; `Retry-After`. Not a full security audit remoto.
- **Discrepancias / pendientes ORQ (no silenciosos):**
  - Actual backend `POST agent/feedback` body `propuestaId`, `valoracion`, `contexto`, **not DERCAS `run_id`,`candidate_key`,`rating`,`action_id`**; no `client_action_id`. Idempotency actual `(user_id,propuestaId,valoracion)`, no global unique one rating; check+insert+`setPreferences` not shown as SQL transaction; remote `outfit_feedback` constraints not verified. Hard filters remain safe, but full DERCAS §7.9 own `recommendation_run`, feature retrieval, `UNIQUE(action_id)`, atomic lock/version and no client feature trust cannot be claimed. No change allowed by task; ORQ contract review.
  - `recommend` feedback does not expose `request_id`,`run_id`,`rules_version`,`model_version` exactly; actual `decisionId`,`modeloVersion`,`trazabilidad.reglasVersion`. No silent contract change.
  - M6 actual contract v4 differs DERCAS names; no `/calendar`,`wear_events`,`client_action_id`; `solicitudId`. `plans.creadoEn` optional output omission; deletion response not verify affected count. No silent change.
  - `mapearProducto` `fotoPath`, `foto_path` alias accepted but output safe; actual makeup Storage not verified. `makeup` migration note no bucket; no academic approval. No service_role.
  - `history` `getRepetitionThreshold` remotely can fallback7 if column/query error; documented not fake. `getSkinTone` can general; `listMakeupProducts` can general; optional parts don't hide core errors. Core IA errors not hidden. **Frontend local fallback is a separate limitation**; no fallback proof. `errorHandler` raw logs risk above. `auth.getUser` network errors handling not remotely verified. `safe delete` response above. ORQ must not interpret synthetic tests as remote proof.
- `errorHandler` output uniform safe response; no stack; no service role; no raw error API. `SUPABASE_UNAVAILABLE`, `SERVICIO_NO_DISPONIBLE`, etc. No new logging. No `request_id` generated. `app` helmet/CORS fail-closed production no `*`, JWT, rate limit, 16kb global (10/12/14MB photo separate). No `Power BI`, no external data, no remote schema.

## 4. Corrección: causa exacta o bloqueo

### Hecho

- Baseline **antes de editar** `npm test` en `Backend`: **287 tests, 287 pass, 0 fail**. Esto no prueba remoto.
- No se encuentra en `Backend/src` proveedor IA externo ni exigencia de `service_role`; proveedor actual **JavaScript propio**, `POST agent/recommend`.
- Remote health **200**; remote no-JWT recommend **401 TOKEN_MISSING**; método real **POST**; Railway existente; no red timeout en esta ejecución; tiempos medidos no son p95.
- Inventario sintético real produce respuesta backend válida sin red; conjuntos completos, disponible, own, hard filters, no invent, no duplicados, ancla/swap, `revalidateProposal`, `apply` no side effects. M4/M5 no regression.
- Calendario/historial/uso sintético real produce respuesta definida, snapshots, IDs, `America/Guayaquil`, `2026-12-01`, idempotencia, corrección/deshacer; no `undefined`, no registros ficticios.
- Makeup synthetic real contract; stats synthetic real recompute; own A/B; security no JWT real route 401. Full `npm test` **309 pass 0 fail** after adding 22 task096 tests.
- No hay diff de código backend; no se puede citar commit/hash; no push; no redeploy.

### Bloqueo real para afirmar IA real

`STYLEMATE_JWT_present=false`; no JWT autorizado suministrado; no acceso a cuenta sintética/authorized remote; no lectura `.env`; no token extraído. Por tanto **no se puede verificar `Supabase Auth.getUser`, JWT propio, RLS remota, inventario real `garments`, `preference_model`, `outfit_feedback`, `agent_decision_log`, persistencia `agent_decision_log`, `logDecision` contra Supabase, respuesta remota 200, respuesta válida remota ni integración Flutter/Android**. `401` noJWT no sirve. No se afirma `SUPABASE_UNAVAILABLE` remoto porque no hay respuesta autenticada. **BLOQUEADO/PARCIAL para CA-G09 real y CP real; no fallback oculto.** No se convierte en bug backend sin causa exacta.

### No hay causa backend reproducible

No se reproduce fallo `recommend` con inventario sintético ni se encuentra causa exacta en servidor. `AGENT_OUTPUT_INVALID`/`SUPABASE_UNAVAILABLE` posibles son código, no diagnóstico remoto. `logDecision` error →503 según contrato existente y test `RF-327`, no se oculta. `Frontend` puede mostrar local fallback, no causa servidor. No se inventa cambio. ORQ debe obtener JWT sintética autorizada + schema/policies read-only si se exige causa remota, y logs reales redactados; no se cambian permisos. Frontend hiding/fallback/textos no se arreglan aquí; no se cambia API.

## 5. Decisiones

1. No editar `Backend/src`, no `git add`, no `git commit`, no `git push`, no `railway`, no Supabase, no migration, no `.env`, no existing tests. No crear docs fuera de `Backend/docs/TASK-096-DIAGNOSTICO.md`.
2. Conservar `POST`, `/api/v1/agent/recommend`, `contexto`, `propuestaIds`, actual `propuestaId`, `modeloVersion`, `trazabilidad`, `agent_decision_log`, `preference_model`, `outfit_feedback`, `garment-photos`, `makeup-photos`, `history`, `stats`, v7 M5. No `NO_COMPATIBLE_OUTFIT`, no `request_id`, no `client_action_id`, no `/calendar`, no `alternatives`, no `run_id`, no `model_version`, no `wear_events`, no `foto_path` raw output added.
3. No `origenEsAgente` hack; no `motorNoDisponible` fix; no `fallback` removal; no hiding error; no physical CP claim. No real IA claim without real backend 200 + valid response + real authorized integration. No paid provider. No service role.
4. `PDF`, `agent.md`, TASK-095, DERCAS formal, Frontend, `.opencode`, `docs/contratos`, shared tickets not modified. `agent.md` absent not invented. `TASK-096` original not edited.
5. **ORQ next:** provide authorized synthetic JWT + account/project read-only verification of Supabase schema/RLS/Storage + real Android; inspect actual remote `agent_decision_log`, `preference_model`, `outfit_feedback`, `garments`, `profiles`, `makeup_products`, `saved_outfits`, `saved_outfit_items`, `outfit_usage_events`, `outfit_plans`, `garment-photos`, `makeup-photos` without printing secrets. Verify safe `POST recommend`, no feedback/reset, response schema, safe logging, Flutter `origenEsAgente`, no local fallback claimed. Consider contract discrepancies above separately. No new requirement inferred.

## 6. Contrato preservado

- `recommendSchema`, `applySchema`, `feedbackSchema`, `resetSchema`, `undoSchema`, `clearSchema`, actual route names, HTTP statuses, error `{error:{code,message,details?}}`, request `contexto`, no owner, `POST`.
- `propuestas`, `usable`, `estado`, `faltantes`, `explicacion`, `modeloVersion`, `trazabilidad`, `maquillaje`; `propuestaIds`, `razones`, `confianza`; no incomplete. `apply` `revalidada`,`cambio`,`efectos`, no side effects.
- M4 flags `incluirAccesorios`,`incluirCartera`,`tipoCartera`,`incluirChaqueta`,`maxAccesorios`,`tipoCalzado`; `ancla`,`modo=cambiar`,`prendaId`,`prendasActuales`,`maxPropuestas`, `RN-19/20/21`.
- Feedback `propuestaId`,±1,`contexto`,`motivo`,`comentario`,`deshecho`,`feedback_id`, `registro.duplicado`, pesos, v1, `feedback conservado`, reset no history delete; `confirmacion=true` decision clear. No remote transaction added.
- M5 contract v7 `incluirMaquillaje`,`usarMaquillajePropio`, output shape, `fotoPath`, no `tonoPiel`, no new `origen` semantics; no makeup photo source change.
- M6 v4 routes, dates, `solicitudId`, `duplicado`, `eliminado`, `eventos`, `planes`, `planesDetalle`, `metadatos`, `sugerencias`, `saved` no use; `CONJUNTO_INCOMPLETO`, `FECHA_FUTURA`,`DUPLICADO`,`NO_ENCONTRADO`,`SERVICIO_NO_DISPONIBLE`.
- M7 `GET /api/v1/stats`, query/output as existing, no new aggregates; no `CA-G07` real claim.
- Fotos `dominant-color`, `PreparedPhoto`, `photo_path`, `photoUrl`, TTL renewal code, `garment-photos`,`makeup-photos`, private, no fake. `node-vibrant` no category. No Backend photo change.

## 7. Cambios realizados

No cambios de producto `Backend/src`; no contratos; no Supabase. Sólo nuevos archivos permitidos:

- `Backend/test/task096.agent.e2e.test.js`
- `Backend/test/task096.history.test.js`
- `Backend/test/task096.makeup.test.js`
- `Backend/test/task096.stats.test.js`
- `Backend/test/task096.security.test.js`
- `Backend/docs/TASK-096-DIAGNOSTICO.md`

Pruebas nuevas **sintéticas**, sin red real, sin datos reales, sin modificar tests existentes. `task096` no sustituye CP formal. No `package.json` ni scripts. No secrets.

## 8. Pruebas realmente ejecutadas

Cwd siempre `C:\Users\vivia\OneDrive\Documentos\Proyecto de pipo\Backend` salvo comandos inline remotos. Node `v26.13.0`. `npm test` `node --test`. No `npm install`. No test output secreto. `Node inline` no se guarda script, no token. `PDF` tool attempt no es prueba backend. `git diff --check` no es test Supabase. No `CP` físico.

### Baseline antes de editar

```text
npm test
→ tests 287, pass 287, fail 0, cancelled 0, skipped 0, todo 0, duration 47318.3466 ms
```

### Focalizada TASK-096

Primer intento honesto:

```text
node --test test/task096.agent.e2e.test.js test/task096.history.test.js test/task096.makeup.test.js test/task096.stats.test.js test/task096.security.test.js
→ tests 22, pass 19, fail 3
```

Tres fallos eran de **las pruebas nuevas**, no regresiones `src`:
1. fixture M5 con `tonos:['rojo']` incompatible => `origen='general'`; se cambia fixture sintética a `tonos=[]`.
2. synthetic adapter throw síncrono no envuelto; se usa `async` para `assert.rejects`.
3. espera incorrecta `all.length=4`; son 5 propios + no `foreign`; se corrige espera, no se filtra dato ni se edita `src`.

Segundo intento:

```text
node --test test/task096.agent.e2e.test.js test/task096.history.test.js test/task096.makeup.test.js test/task096.stats.test.js test/task096.security.test.js
→ tests 22, pass 22, fail 0, cancelled 0, skipped 0, todo 0, duration 2064.3683 ms
```

### Suite completa después

```text
npm test
→ tests 309, pass 309, fail 0, cancelled 0, skipped 0, todo 0, duration 34695.9082 ms
```

287 baseline +22 task096 =309. `[StyleMate API] fallo al atender el historial` y CORS warnings existentes no implican fallo; no se imprimen secretos. No se ejecuta `node --test` remoto ni integración Supabase.

### Red real existente sin credenciales

```text
Node fetch Promise.allSettled, timeout=20000, no Authorization, no token output
GET /api/v1/health → 200, JSON, ~5283 ms
POST /api/v1/agent/recommend {"contexto":{}} →401 TOKEN_MISSING JSON, ~5763 ms
```

Shell `STYLEMATE_JWT_present=false`, `SM_API_BASE_present=false`. No output `jwt`,`token`,`Authorization`,`user`,`email`,`photo`,`foto_path`, signed URL. No health-only. No `scripts/verify-agent.mjs` (writes feedback/reset). No `feedback`, no reset, no remote read/write Supabase. **No remote authorized functional recommendation; no CP remoto.**

### Git QA

```text
git status --short; git branch --show-current; git remote -v
→ main; origin backend provided; preexisting untracked preserved; no changes to .env/.opencode/PDF/Frontend
git diff --check
→ no output/findings
```

No `git diff --cached`, no staged changes; no `git add`; no commit. No `git diff` secret scan output; no reading `.env`. `Backend` all untracked preexisting + authorized new files means `git diff` doesn't list new untracked; review is by direct file read. **No declaración QA final ORQ.**

## 9. CP pendientes

- **CP-01…CP-72 no aprobado globalmente.** CP físicos Android, JWT real, RLS/Storage remoto, SQL migraciones reales, `Supabase` actual, restart/persist remote, real Flutter, accessibility, screenshots, network retry real, no double submit real, no private data output real, no remote benchmark p95, no real use/calendar persistence no son ejecutados.
- `CP-52` baseline only; no `100 generations` p95. `CP-53` no Android. `CP-57` no Storage upload interruption real. `CP-58/59` synthetic no physical. `CP-61…CP-72` synthetic not full Supabase recommendation_run persistence; `CP-70` baseline no real fault injection remote; `CP-72` no remote persistent inspection. `CP-73…CP-92` no aplica. No `CA-G01…CA-G15` formal.
- Real IA end-to-end remains `BLOQUEADO/PARCIAL`: **falta JWT real autorizado** + remoto Supabase verificado + respuesta remota válida + integración Android. RLS/Storage no probado. No `service_role`. No `fallback` como evidencia. No `agent.md`, no TASK-095, no academic approval invented.

## 10. Riesgos

- Sin acceso remoto no se verifican reales `agent_decision_log`, `preference_model`, `outfit_feedback`, `garments`, `profiles`, `makeup_products`, `saved_outfits`, `outfit_usage_events`, `outfit_plans`, `wear_events`, `recommendation_runs`, `recommendation_feedback`, `agent_models`, `information_schema`, `storage.buckets`,`storage.objects`, RLS policies, migraciones aplicadas, `auth.uid`, session JWT, `storage` bucket privacy, no secrets remote. No se usa `service_role`.
- `SUPABASE_UNAVAILABLE` no identifica si es red, tabla, policy, schema, user; no silenciar. `getSkinTone`,`listMakeupProducts`,`getRepetitionThreshold` optional safe; `logDecision` no silent fallback; Frontend local fallback separate. `errorHandler` raw logging recommendation; no logs remote.
- `agent_feedback` contract discrepancy and non-transactional sequence as above; no claim full DERCAS `action_id` if current app relies on DB not inspected. no remote race proof. `history` proposed unique constraints no remote proof; `delete` response caveat. no change.
- `mapearEvento` no `metadatos` per event output; `creadoEn` optional plans; no invented; `snapshotPersistido` uses raw. no schema migration.
- Storage TTL=3600 no permanent security; renewal needed; cache vs expiry; no Storage real. `refreshPhotoUrls` keeps old on failure; no invented foto; no raw path UI. `node-vibrant` `null` manual.
- `makeup` actual migration academic pending, no remote; own makeup vs generated M5 catalog; `fotoPath` not automatically signed backend. no M5 change.
- CP formal, Android physical, DERCAS admin exclusions pending; no academic acceptance. No `Power BI`, no external service, no `service_role`, no clone/push, no `agent.md`, no TASK-095.
- **Siguiente dependencia:** ORQ verificar fuentes/acceso y pasar JWT sintética autorizada + acceso read-only seguro + logs redactados + Android synthetic; decidir contratos pendientes; luego prueba remota `POST recommend` sin writes, `history`,`stats`,`makeup`,`Storage`, `RLS`, `Android`; no redeploy sin causa + tests + verificación endpoint + health. ORQ decide QA; no ORQ acceptance por este informe.

## 11. Skills reales / session

- Skills cargadas realmente con `skill`: **`nodejs-backend-patterns`**, **`supabase`**. No `frontend-design`, no `flutter-apply-architecture-best-practices` por BE; no skills fabricadas.
- **Session id:** no expuesto por el host a este agente. No se inventa; encargo real `TASK-096-BE`, proyecto Engram `proyecto de pipo`, `mem_current_project` confirmado `proyecto de pipo`. No `mem_session_start`, no `mem_session_summary`, no `mem_save`, no commit/push. `mem_current_project` `project_source=config`.
- No subagentes lanzados. `agent.md` no presente. `TASK-095` no leído. No concepto visual usado. No `.opencode` modificado. No `service_role` valores. No secretos en informe.
