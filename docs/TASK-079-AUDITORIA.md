# TASK-079 — Auditoría de dependencias: resultados reales

> **Estado: NO SE APLICÓ NINGUNA ACTUALIZACIÓN.** Todas las combinaciones
> propuestas rompieron la suite. El `Backend/` real conserva
> `zod ^3.23.8` y `node-vibrant ^4.0.3` y sigue con 254/254 pruebas en verde.
> No se ejecutó `npm audit fix --force`. Sin despliegue, GitHub, commits ni push.

## 1. Metodología

Se copió `Backend/` tres veces a
`C:\Users\vivia\AppData\Local\Temp\opencode\task079\` (`a-zod`, `b-vibrant`,
`c-both`), excluyendo `node_modules`, `.git` y el `.env` real (este último para
no duplicar secretos). Cada copia conservó `package.json`,
`package-lock.json`, `src/` y `test/`. Los comandos se ejecutaron **dentro de
cada copia**, sin tocar el proyecto real.

## 2. Resultados exactos

| Escenario | Comando de instalación | `npm install` | `npm test` | Resultado |
|---|---|---|---|---|
| (a) solo zod | `npm install zod@4.6.7 --save` | EXIT 0; queda 5 moderate (la alta desaparece) | **EXIT 1 — 254 tests, 204 pass, 50 fail** | Roto: errores `ZodError` y aserciones `400 !== 200` / `400 !== 503`. El contrato v1 y rutas como `/history` y `/stats` dejan de validar igual. |
| (b) solo node-vibrant | `npm install node-vibrant@3.1.6 --save` | EXIT 0; queda 5 vulnerabilidades (4 moderate, 1 high) | **EXIT 1 — 116 tests, 96 pass, 20 fail** | Roto: `Error: Cannot find module 'node-vibrant/node'`. La v3 no expone el subpath que usa `src/services/color.service.js`. |
| (c) ambas | `npm install zod@4.6.7 node-vibrant@3.1.6 --save` | EXIT 0; queda 4 moderate | **EXIT 1 — 116 tests, 95 pass, 21 fail** | Roto por las dos causas anteriores. |

Ninguna combinación alcanzó 254/254, por lo que **no se cumplió la condición
de salida** del procedimiento y no se aplicó nada en `Backend/`. No se realizó
`node --check` de una combinación aprobada porque ninguna lo fue.

## 3. Mitigaciones ya presentes en el código real

- `src/app.js`: `express.json({ limit: '16kb' })` para el resto de rutas.
- `src/routes/color.routes.js`: parseadores propios montados antes del límite
  global (`raw` 12 MB, `json` 14 MB); cuerpo malformado o excesivo degrada a
  `200` con `data: null`, salvo el `401` del JWT.
- `src/services/color.service.js`: `MAX_IMAGE_BYTES = 10 MB` sobre bytes
  decodificados, `MAX_DIMENSION = 200`, `DETECTION_TIMEOUT_MS = 8000`,
  verificación de **magic bytes** JPG/PNG y de integridad estructural
  (EOI `FF D9` en JPG; `IHDR`/`IEND` en PNG) **antes** de entregar los bytes a
  Vibrant/Jimp, más un `withTimeout` que impide colgar la petición.
- Resultado: la ruta de color no entrega datos arbitrarios al parser de
  `file-type`/Jimp y falla cerrando en `null`, sin exponer detalles.

## 4. Riesgo residual

- `zod <4.6.6` (high): agotamiento de memoria al validar colecciones
  grandes con restricciones. Los bodies están acotados (16 kb global,
  14 MB solo en color) y las rutas del agente tienen rate limits propios,
  pero la vulnerabilidad sigue existiendo en la dependencia.
- `file-type`/`node-vibrant` (5 moderate): bucle infinito del parser ASF ante
  entradas malformadas con sub-cabecera de tamaño cero. Las comprobaciones de
  magic bytes, integridad, tamaño y timeout reducen la exposición, pero no
  eliminan el defecto de la librería.

## 5. Propuesta (tarjeta aparte, NO ejecutada aquí)

Migración controlada en una tarea nueva con autorización de ORQ:
1. Adaptar los esquemas y el manejo de errores a la API de zod 4 y actualizar
   los tests de contrato; ejecutar la suite completa.
2. Sustituir `node-vibrant@4` por una versión/fork mantenido que exponga una
   API compatible, o reescribir el adaptador de color con la API nueva,
   conservando las mismas verificaciones de bytes y timeout.
3. Solo aplicar si `npm test` da 254/254 y `node --check src/**` pasa; después
   repetir `npm audit --omit=dev`.

## 6. Estado final del Backend real (sin cambios de dependencias)

- `npm test` → EXIT 0: **254 tests, 254 pass, 0 fail**.
- `npm audit --omit=dev` → EXIT 1: **6 vulnerabilidades (5 moderate, 1 high)**,
  con correcciones disponibles solo mediante actualizaciones breaking.
- `package.json` y `package-lock.json` sin modificar por TASK-079.
