# Sincronizador UGR Virtual

Módulo independiente que sincroniza la app con el campus
[`virtual.ugr.edu.ar`](https://virtual.ugr.edu.ar) (Moodle): detecta **tareas nuevas**
de las materias mapeadas, **publica en la campana los avisos recientes** de los foros
Avisos/Consultas y **sugiere sus eventos al cronograma** (clases de consulta,
entregas, encuentros, «sin clases»), evita duplicar **parciales** ya cargados desde el
cronograma y completa el **enlace a UGR Virtual** de tareas y parciales que quedaron
sin URL.

No depende de la interfaz de la app: se puede usar desde el CLI, desde el botón
«🔄 Sincronizar UGR» del panel (vía `src/app/actions.tsx`) o como librería.

## Estructura

```
ugr-sync/
├── docs/
│   └── GUIA-SINCRONIZACION.md   # mapa completo del sync (léelo primero)
├── lib/
│   ├── sync/                    # trozos del núcleo (conexión, cursos, avisos, cronograma DB)
│   ├── sync-core.mjs            # detección de tareas, notas, complemento campus
│   ├── cronograma-oficial.mjs   # PDF/Word + Zoom
│   ├── zoom-enlaces-comision.mjs  # catálogo JSON → horarios.url_clase
│   ├── zoom-cursada.mjs         # emparejar enlace ↔ horario semanal
│   ├── foros-notas.mjs          # nota de cada publicación en un foro calificado
│   ├── constantes.mjs, red.mjs, autenticar.mjs, …
│   └── parsers: materias, tareas, calendario, avisos, …
├── scripts/
│   ├── sync.mjs                 # CLI comisión
│   ├── sincronizar-cronogramas.mjs
│   └── lib/flujo-sync-comision.mjs
└── test/
```

**Guía detallada:** [docs/GUIA-SINCRONIZACION.md](./docs/GUIA-SINCRONIZACION.md)

## Cómo se usa

Requisitos: credenciales en `.env.local` (nunca en git) y base Turso corriendo.

```bash
# 1. Iniciar sesión y guardar la cookie (data/ugr-sesion.json, no se commitea)
npm run ugr:login

# 2. Sincronizar (modo interactivo: pregunta antes de insertar)
npm run ugr:sync

# 2b. Variantes
npm run ugr:sync -- --dry   # solo muestra, no escribe nada
npm run ugr:sync -- --yes   # inserta tareas, avisos y cronogramas PDF/Zoom sin preguntar
npm run ugr:cronogramas     # solo cronograma oficial + Zoom + higiene
```

Correr los tests del módulo:

```bash
node --test ugr-sync/test
```

## Optimizaciones de rendimiento (2026)

- **Concurrencia adaptativa**: `conPool` usa mínimo **8** hilos y escala con los cores disponibles (antes fijo en 4). Mejora el throughput de scraping HTTP sin sobrecargar Moodle.
- **Queries batch en DB**: operaciones como `insertarHorariosDetectados`, `describirActualizacionFechas`, `insertarParcialesSiFaltan`, `aplicarProgresoCampus`, `insertarEventosCronograma` ahora usan cláusulas `IN (...)` para reducir decenas de roundtrips a 1–3 queries por operación.
- **Tests**: suite completa pasa (207 tests en `ugr-sync/test`).

## Qué hace el sync, con detalle
1. **Mapea cursos → materias**: lista los cursos del campus (`/course/index.php`),
   recupera el nombre completo si Moodle lo sirve truncado y los empareja con las
   materias locales por nombre literal (ignora el prefijo de versión, p. ej.
   `(V.TUCS.1.07.2)`).
2. **Detecta tareas nuevas** leyendo el overview de cada curso (`/course/overview.php`):
   tareas, foros y cuestionarios. Una actividad no se propone si:
   - ya existe una tarea local con el mismo nombre (núcleo igual o tolerando
     sufijos), o
   - ya está cargada como **parcial** en la misma materia: `coincidirParcial()`
     la empareja por **núcleo del nombre** o por la **misma fecha de vencimiento**,
     con lo que los parciales del cronograma no se importan como tarea dos veces.
3. **Completa enlaces pendientes**: tanto las tareas como los parciales que nacieron
   sin URL (los del cronograma) reciben el link real a Moodle cuando la actividad
   aparece en el campus. Solo se escribe cuando la columna `url` está vacía: nunca
   pisa un enlace existente.
4. **Trae el calendario del curso**, el que ve el alumno en UGR Virtual: clases
   sincrónicas, encuentros y revisiones entran al cronograma (sin duplicar la
   misma fecha y título). Si la misma clase se repite, también queda el horario
   semanal. «Vencimiento de…», «Se abre…» y «Se cierra…» no se copian como una
   clase nueva: completan la fecha de la tarea o el parcial que ya existe.
5. **Detecta avisos y eventos espontáneos**: recorre los foros informativos de
   cada curso, aunque el nombre no sea exacto («Avisos», «Avisos de la cátedra»,
   «Foro de novedades», Consultas, …). Toma los hilos con actividad en los
   **últimos 7 días** y, dentro del hilo, el anuncio del docente: el mensaje que
   lo abre o un recordatorio posterior. Cada aviso se registra una sola vez
   (clave `curso_id + hilo_id`). Si se confirma, va a la campana. Un cambio de
   cursada sin fecha firme (aula nueva, prórroga) entra igual; el material, la
   grabación y la publicación de notas no. Cuando el texto sí tiene una fecha de
   hoy en adelante, además se sugiere el evento al cronograma (consulta,
   encuentro, entrega, examen, «sin clases»). Las fechas de vencimiento se leen
   en hora de Argentina, que es la que muestra el campus.
6. **Trae la nota de los foros calificados**: en un foro con calificación (ej.
   «Hallazgos de la Semana») la nota no está en el índice sino en cada
   publicación (`span.ratingaggregate`). `lib/foros-notas.mjs` abre el índice,
   identifica la discusión del alumno por su id de usuario y toma la nota de su
   post. Cada alumno recibe la suya.

El recorrido es **paralelo** (concurrencia 4): overviews de todos los cursos,
índices de foros, páginas de foro y post de cada hilo se piden de a cuatro. Además,
el detalle de fechas (apertura/vencimiento) solo se lee para las tareas que todavía
no existen en la base, así un sync sin novedades no encadena un pedido HTTP por tarea.

## Notas

- El campus no ofrece API pública para estudiantes: se reutiliza la sesión HTTP
  (cookies de Moodle). Si Moodle cambia el HTML de los índices, puede requerir
  un ajuste menor en los parsers (`lib/materias.mjs`, `lib/tareas.mjs`).
- Las migraciones de base (incluida la columna `parciales.url`) viven en
  [`database/migrate.mjs`](../database/migrate.mjs) y se corren con `npm run migrate`.