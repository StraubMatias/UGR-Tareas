---
name: ugr-tareas
description: Operating manual for the UGR-Tareas repo (Next.js 16 + React 19 + libsql study board). Real commands (typecheck, full test suite, UGR/SIU sync), Windows/PowerShell pitfalls, local libsql IN(?) limitation, and a map of where each piece of business logic lives. Load it before touching this project, running its commands, or refactoring shared data.
---

# UGR-Tareas — Operating Manual

Tablero privado de cursada (tareas, grupos, parciales, promoción, plan de
estudio): Next.js 16, React 19, libsql, tests con `node:test`.

## Comandos (desde la raíz del proyecto)

| Tarea | Comando |
|---|---|
| Typecheck | `cmd /c node_modules\.bin\tsc.cmd --noEmit` |
| Tests completos (~397) | `cmd /c node --test tests\**\*.test.mjs ugr-sync\test\**\*.test.mjs siu-sync\test\**\*.test.mjs` (equivale a `npm test`) |
| Lint | `npm run lint` |
| Migraciones DB | `npm run migrate` |
| Sync UGR | `npm run ugr:login` y luego `npm run ugr:sync` (también `npm run ugr:cronogramas`) |
| SIU | `npm run siu:login` (prueba de conexión) |

- En este entorno **PowerShell bloquea `npx`**: invocar con `cmd /c ...` o
  directo a `node_modules\.bin\*`.
- `typescript` está aliado a TS6 (`@typescript/typescript6`): usar siempre el
  `tsc` local (`node_modules\.bin\tsc.cmd`), nunca un tsc del sistema.

## Trampas (aprendidas a puro golpe)

- **El driver libsql LOCAL no puede bindear arrays en `IN (?)`** (el cliente
  Turso HTTP sí). Si hac falta una lista IN en el driver local, expandir los
  placeholders uno por uno.
- **Los identifiers compuestos largos en español son imanes de typo**
  (p. ej. `finalesOcultosPorAlumno`): al crearlos o renombrarlos, correr tsc de
  inmediato y confiar la salida del compilador, no en re-leer archivos.
- **Rules of hooks**: `useMemo`/`useEffect` SIEMPRE antes de un early-return
  (`if (cargando) return ...`).
- **Dos sistemas de IDs**: materias UGR (`id` tipo `m1`, nombres con códigos
  `(...) V.TUCS`) y plan de estudio (`codigo` tipo `1.1.1`; `PLAN_DE_ESTUDIO`
  en `src/app/plan-utils.ts`, `CODIGOS_PLAN` en `src/server/action-internals.ts`).
  Unirlos por **nombre normalizado de materia**, nunca por ID cruce.
- No mutar el array compartido `materias` en vistas (ranking, promoción y
  calendario derivan de él): los helpers deben devolver copias nuevas.
- El tool `grep` con patterns de `.tsx` a veces devuelve vacío: leer el archivo directamente.
- **Vercel**: el install va en `vercel.json` (`npm ci --legacy-peer-deps`, espejo de CI). El warning `Unknown env config "cache-dir"` del build de Vercel es del env de Vercel mismo: cosmético, no pelear con él.
  directo.

## Mapa de la lógica de negocio

- `src/core/cursada.ts` — tipos de dominio y helpers (`pareceFinalExamen`,
  `ocultarFinalesPromocionados`, `normalizarNombreMateria`).
- `src/lib/promocion-materia.ts` + `src/lib/estado-materia-ui.ts` — reglas del
  badge por materia ("Promociona", "Regulariza", …); fuente de verdad de la
  vista **Promoción**. `calcularBadgeEstadoMateria` depende del tiempo.
- `src/lib/promocion-finales.ts` — finales a ocultar por alumno: unión de la
  fuente explícita (`progreso_materias`) y la computada (mismas reglas de
  promoción).
- `src/app/actions/estado.ts` — `obtenerEstadoCompleto`: arma el estado completo
  del tablero en el servidor.
- `src/lib/importar-plan-siu.ts` — importación SIU: escribe estados en
  minúsculas en `progreso_materias`
  (`pendiente|cursando|aprobada|promocionada`).
- `ugr-sync/` — sync UGR/Moodle (parsers, auth, `lib/sync-core.mjs`
  optimizado por lotes). `siu-sync/` — SIU.
- Tests: `tests/`, `ugr-sync/test/`, `siu-sync/test/`.

## Reglas de trabajo en este repo

- Fix chico = edición chica (`edit_file` directo). Compilador primero, tests
  después, en loop corto. **Cero scripts desechables** para cambios de pocas
  líneas.
- Cambios mínimos y enfocados: no reescribir código vecino; no tocar lo que no
  pide la tarea.
- **NUNCA commitear ni hacer push**: dejar los cambios listos y verificados y
  sugerir el mensaje del commit (imperativo, sujeto ≤50 chars, sin puntuación
  final). El que commitea es siempre el usuario.
