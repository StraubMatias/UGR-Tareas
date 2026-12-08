// Núcleo de sincronización UGR Virtual (CLI + server actions).
// Módulos extraídos: ./sync/* (conexión, cursos, avisos, cronograma DB, pool, env).
// Mapa completo: ugr-sync/docs/GUIA-SINCRONIZACION.md
import { randomUUID } from 'node:crypto';
import { extraerConsignasDeCurso, extraerFechasActividad, extraerNotasDeLibreta, extraerProgresoDeActividad, priorizarNotaDeUltimoIntento, urlDeUltimaRevision } from './tareas.mjs';
import { buscarNotaEnForo, esIndiceDeForo } from './foros-notas.mjs';
import { debeOmitirSyncHitosAssign, priorizarYFiltrarRevisionCampus } from './sync-optimizacion.mjs';
import {
  claveTareaParaEmparejar,
  coincidirActividadMoodle,
  coincidirMateria,
  coincidirNombreTarea,
  coincidirParcial,
  emparejarCursosConMaterias,
  filtrarTareasDuplicadas,
  formatearNotaParaMostrar,
  formatearFechaTablero,
  fechasACorregir,
  agruparResumenSync,
  anexarLineasResumenSync,
  armarMensajeCursada,
  inferirTipoTarea,
  limpiarTextoParaBusqueda,
  fechaDeEvaluacion,
  pareceEvaluacion,
  pareceParcialCuatrimestre,
  actividadEsParcialDeCursada,
  tituloPareceClaseDePlan,
  esExamenFinalDelCronograma,
  parcialYaSeRindio,
  esNombreConsignaValido,
  normalizarNombre,
  separarEvaluaciones
} from './normalizar.mjs';

export {
  emparejarCursosConMaterias,
  filtrarTareasDuplicadas,
  agruparResumenSync,
  anexarLineasResumenSync,
  armarMensajeCursada,
  limpiarTextoParaBusqueda,
  separarEvaluaciones,
  describirActualizacionFechas
};
import { conectarUGR, conectarUGRCon } from './sync/conexion.mjs';
import { conPool } from './sync/pool.mjs';
import { listarCursosDelCampus, mapeosInscripcionesCampus, asegurarMateriasDeLaCursada } from './sync/cursos-campus.mjs';
import { detectarAvisosMoodle } from './sync/avisos-detectar.mjs';
import { insertarAvisosDetectados, aprobarAvisos, rechazarAvisos } from './sync/avisos-db.mjs';
import { insertarEventosCronograma } from './sync/cronograma-db.mjs';

export {
  conectarUGR,
  conectarUGRCon,
  conPool,
  listarCursosDelCampus,
  mapeosInscripcionesCampus,
  asegurarMateriasDeLaCursada,
  detectarAvisosMoodle,
  insertarAvisosDetectados,
  aprobarAvisos,
  rechazarAvisos,
  insertarEventosCronograma
};

import { ajustarClasesAlHorario, clasificarEventosCalendario, extraerEventosCalendario, timestampsMesesActivosDelPeriodo } from './calendario.mjs';
import { sincronizarEnlacesZoomHorarios, textoPareceColumnasFusionadas } from './cronograma-oficial.mjs';

export { sincronizarEnlacesZoomHorarios };
import { UGR_BASE_URL, UGR_RUTAS } from './constantes.mjs';
import { cabeceraCookies } from './autenticar.mjs';
import { extraerEnlacesDeCursada, interpretarCondiciones, textoDeArchivoCampus, urlArchivoDeRecurso } from './metodologia.mjs';
import {
  esTareaBuzonEntregasMultiples,
  esUrlAssign,
  listarTareasAssignConUrl,
  quitarHitosAssignDeTareasSimples,
  sincronizarEntregasAssignDesdeHtml
} from './assign-entregas.mjs';

async function notaDePagina(cliente, html) {
  if (!html) return { nota: null, entregada: false };
  const progreso = extraerProgresoDeActividad(html);
  if (progreso.nota != null) return progreso;
  const revision = urlDeUltimaRevision(html);
  if (!revision) return progreso;
  const detalle = await cliente.pedir(revision);
  if (!detalle?.html || detalle.es_requiere_login) return progreso;
  const deRevision = extraerProgresoDeActividad(detalle.html);
  return {
    nota: deRevision.nota,
    entregada: progreso.entregada || deRevision.entregada
  };
}

// Evita pedir el HTML de cada actividad en cada sync: el índice alcanza si las
// fechas coinciden y el cierre no está en la ventana reciente.
function actividadNecesitaDetalleFechas(existente, tarea) {
  const parcheIndice = fechasACorregir(existente, tarea);
  if (parcheIndice.inicio || parcheIndice.fin) return true;
  const inicio = existente?.inicio;
  if (!inicio || inicio === 'Sin fecha') return true;
  const fin = existente?.fin;
  if (!fin || fin === 'Sin fecha') return true;
  const cierre = new Date(
    String(fin).includes('T') ? fin : `${fin}T23:59:59.999-03:00`
  ).getTime();
  if (!Number.isFinite(cierre)) return true;
  const ahora = Date.now();
  const hace7 = 7 * 24 * 60 * 60 * 1000;
  const dentro30 = 30 * 24 * 60 * 60 * 1000;
  return cierre >= ahora - hace7 && cierre <= ahora + dentro30;
}

async function fechasDeDetalle({ cliente, tarea }) {
  try {
    if (!tarea?.url) return { inicio: null, fin: null, notaIntento: null, entregada: false };
    const pagina = await cliente.pedir(tarea.url);
    if (!pagina?.html || pagina.es_requiere_login) return { inicio: null, fin: null, notaIntento: null, entregada: false };
    const progreso = await notaDePagina(cliente, pagina.html);
    return {
      ...extraerFechasActividad(pagina.html),
      notaIntento: progreso.nota,
      entregada: progreso.entregada
    };
  } catch {
    return { inicio: null, fin: null, notaIntento: null, entregada: false };
  }
}

function pareceCuestionarioHecho(html) {
  return /quizreviewsummary|\/mod\/quiz\/review\.php|intento\s+\d+/i.test(html || '');
}

/**
 * Nota de un foro calificado.
 * El índice del foro no muestra la nota: cada publicación se califica por
 * separado. Se recorren las discusiones buscando la del alumno y se toma la
 * nota de su publicación (`span.ratingaggregate`).
 */
async function notaDeForo(cliente, url, alumnoNombre) {
  const autor = String(alumnoNombre || '').trim();
  try {
    // El id de usuario sale de la sesión del campus, así que el nombre del
    // tablero solo sirve de respaldo.
    const hallada = await buscarNotaEnForo(cliente, { url, autor: autor || null });
    if (hallada.nota != null) return { nota: hallada.nota, entregada: true };
    return { nota: null, entregada: false };
  } catch {
    return { nota: null, entregada: false };
  }
}
// La nota no está en el índice del curso: está en la página de cada actividad
// («Ver en UGR»). Se abre con la sesión de quien sincroniza. Los cuestionarios
// van primero y, si se pide, cada nota se guarda en cuanto se lee.
async function leerNotasDeEnlaces({
  cliente,
  db,
  materiaIds,
  alumnoId,
  alumnoNombre,
  guardar = false,
  procesarEntregasAssign = true
}) {
  if (!cliente || !materiaIds?.length) return { notas: [], cargadas: [], noLeidas: [], pendientesEntrega: [] };
  const marcas = materiaIds.map(() => '?').join(', ');
  const tareas = await db.execute({
    sql: `SELECT t.id, t.materia_id, t.nombre, t.url, t.con_nota, m.nombre AS materia,
                 nt.nota AS nota_guardada, nt.cargada_en AS nota_cargada_en, nt.cerrada AS nota_cerrada,
                 c.completada_en AS completada_en
          FROM tareas t JOIN materias m ON m.id = t.materia_id
          LEFT JOIN notas_tareas nt ON nt.tarea_id = t.id AND (nt.alumno_id = ? OR LOWER(nt.alumno) = LOWER(?))
          LEFT JOIN completadas c ON c.tarea_id = t.id AND (c.alumno_id = ? OR LOWER(c.alumno) = LOWER(?))
          WHERE t.materia_id IN (${marcas}) AND TRIM(COALESCE(t.url, '')) != ''
            AND (COALESCE(t.tipo, '') != 'foro' OR t.con_nota = 1)`,
    args: [alumnoId || '', alumnoNombre || '', alumnoId || '', alumnoNombre || '', ...materiaIds]
  });
  const parciales = await db.execute({
    sql: `SELECT p.id, p.materia_id, p.nombre, p.url, p.fecha, m.nombre AS materia,
                 np.nota AS nota_guardada, np.cerrada AS nota_cerrada
          FROM parciales p JOIN materias m ON m.id = p.materia_id
          LEFT JOIN notas_parciales np ON np.parcial_id = p.id AND (np.alumno_id = ? OR LOWER(np.alumno) = LOWER(?))
          WHERE p.materia_id IN (${marcas}) AND TRIM(COALESCE(p.url, '')) != ''`,
    args: [alumnoId || '', alumnoNombre || '', ...materiaIds]
  });
  const lista = [
    ...tareas.rows.map((fila) => ({
      ...fila,
      tabla: 'tareas',
      fecha: null,
      esBuzonMulti: esUrlAssign(fila.url) && esTareaBuzonEntregasMultiples(fila.nombre)
    })),
    ...parciales.rows.map((fila) => ({ ...fila, tabla: 'parciales', esBuzonMulti: false }))
  ];

  const { consultar: aConsultar } = priorizarYFiltrarRevisionCampus(lista, {
    omitirBuzonMulti: !procesarEntregasAssign
  });

  const notas = [];
  const cargadas = [];
  const noLeidas = [];
  const pendientesEntrega = [];
  const aGuardar = [];
  await conPool(aConsultar, 8, async (fila) => {
    try {
      if (esUrlAssign(fila.url) && esTareaBuzonEntregasMultiples(fila.nombre) && !procesarEntregasAssign) {
        return;
      }
      const pagina = await cliente.pedir(fila.url);
      const esQuiz = /\/mod\/quiz\//.test(String(fila.url));
      if (!pagina?.html || pagina.es_requiere_login) {
        if (esQuiz) noLeidas.push({ materia: fila.materia, nombre: fila.nombre });
        return;
      }
      const esAssign = esUrlAssign(fila.url);
      let resumenEntregas = null;
      if (esAssign && guardar && alumnoId && procesarEntregasAssign) {
        const syncEnt = await sincronizarEntregasAssignDesdeHtml({
          cliente,
          db,
          tareaId: fila.id,
          alumnoId,
          alumnoNombre,
          html: pagina.html,
          baseUrl: UGR_BASE_URL
        });
        resumenEntregas = syncEnt.resumen;
      }
      let progreso;
      if (esAssign && resumenEntregas) {
        progreso = {
          nota: resumenEntregas.notaParaTablero ?? null,
          entregada: resumenEntregas.entregada
        };
      } else if (esIndiceDeForo(fila.url)) {
        // Foro calificado: la nota está en la publicación del alumno, no en el
        // índice. Se busca la discusión donde participó y se toma su nota.
        progreso = await notaDeForo(cliente, fila.url, alumnoNombre);
      } else {
        progreso = await notaDePagina(cliente, pagina.html);
      }
      if (progreso.nota == null && !progreso.entregada && !resumenEntregas) {
        if (esQuiz && pareceCuestionarioHecho(pagina.html)) noLeidas.push({ materia: fila.materia, nombre: fila.nombre });
        return;
      }
      // Acumulamos resultados para batching si fuera necesario, 
      // pero por ahora optimizamos el flujo de errores y concurrencia.
      const item = {
        materiaId: fila.materia_id,
        materiaNombre: fila.materia,
        nombre: fila.nombre,
        id: fila.id,
        tabla: fila.tabla,
        fecha: fila.fecha || null,
        nota: progreso.nota,
        entregada: progreso.entregada,
        forzar: guardar && progreso.nota != null
      };
      notas.push(item);

      // Se guarda todo en un solo batch al final: una escritura por enlace
      // multiplicaba los round-trips a la base.
      if (guardar && alumnoId && (item.nota != null || item.entregada)) aGuardar.push(item);
    } catch (error) {
      // Log más detallado para debug sin romper el flujo
      console.warn(`Fallo procesando ${fila.nombre || fila.url}: ${error?.message || 'Error desconocido'}`);
      
      if (esUrlAssign(fila.url)) {
        noLeidas.push({ materia: fila.materia, nombre: fila.nombre, error: 'assign' });
      } else if (/\/mod\/quiz\//.test(String(fila.url))) {
        noLeidas.push({ materia: fila.materia, nombre: fila.nombre });
      }
    }
  });
  if (aGuardar.length > 0) {
    try {
      const escrito = await aplicarProgresoCampus({ db, progreso: aGuardar, alumnoId, alumnoNombre });
      cargadas.push(...escrito.cargadas);
      pendientesEntrega.push(...(escrito.pendientesEntrega || []));
    } catch (error) {
      // Si la escritura falla, lo que ya se leyó del campus no se pierde.
      console.error('No se pudo guardar el progreso leído del campus:', error?.message || error);
    }
  }
  return { notas, cargadas, noLeidas, pendientesEntrega };
}

export async function cargarNotasDesdeEnlaces({
  cliente,
  db,
  materiaIds,
  alumnoId,
  alumnoNombre,
  procesarEntregasAssign = true
}) {
  return leerNotasDeEnlaces({
    cliente,
    db,
    materiaIds,
    alumnoId,
    alumnoNombre,
    guardar: true,
    procesarEntregasAssign
  });
}

async function fingerprintEntregasAssign(db, tareaId, alumnoId) {
  const res = await db.execute({
    sql: `SELECT numero, indice_entrega, es_activa, estado, nota FROM tareas_entregas
          WHERE tarea_id = ? AND alumno_id = ? ORDER BY numero ASC`,
    args: [tareaId, alumnoId]
  });
  return JSON.stringify(
    (res.rows || []).map((r) => [r.numero, r.indice_entrega, r.es_activa, r.estado, r.nota])
  );
}

/** Huellas de varios buzones en una sola consulta, para la precarga del lote. */
async function fingerprintsEntregasAssignLote(db, tareaIds, alumnoId) {
  const mapa = new Map();
  if (!Array.isArray(tareaIds) || tareaIds.length === 0) return mapa;
  const res = await db.execute({
    sql: `SELECT tarea_id, numero, indice_entrega, es_activa, estado, nota FROM tareas_entregas
          WHERE tarea_id IN (${tareaIds.map(() => '?').join(', ')}) AND alumno_id = ? ORDER BY tarea_id, numero`,
    args: [...tareaIds, alumnoId]
  });
  for (const fila of res.rows || []) {
    if (!mapa.has(fila.tarea_id)) mapa.set(fila.tarea_id, []);
    mapa.get(fila.tarea_id).push([fila.numero, fila.indice_entrega, fila.es_activa, fila.estado, fila.nota]);
  }
  return mapa;
}

/** Corre primero en cada lote de materias: entregas múltiples + devoluciones Word. */
export async function sincronizarHitosAssignEnMaterias({
  cliente,
  db,
  materiaIds,
  alumnoId,
  alumnoNombre
}) {
  await quitarHitosAssignDeTareasSimples(db, materiaIds);
  const filas = await listarTareasAssignConUrl(db, materiaIds);
  const lineasInforme = [];
  const notasCargadas = [];
  const tareasEntregasActualizadas = [];
  const idsSinNota = [];
  if (!filas.length || !alumnoId) return { lineasInforme, notasCargadas, tareas: 0, tareasEntregasActualizadas };

  // Precarga batch: dos consultas para todos los buzones, en vez de tres por buzón.
  const idsFilas = filas.map((fila) => fila.id);
  const [resEntregasPre, huellasAntes] = await Promise.all([
    db.execute({
      sql: `SELECT tarea_id, es_activa, nota, sincronizado_en FROM tareas_entregas
            WHERE tarea_id IN (${idsFilas.map(() => '?').join(', ')}) AND alumno_id = ?`,
      args: [...idsFilas, alumnoId]
    }),
    fingerprintsEntregasAssignLote(db, idsFilas, alumnoId)
  ]);
  const entregasPorTarea = new Map();
  for (const fila of resEntregasPre.rows || []) {
    if (!entregasPorTarea.has(fila.tarea_id)) entregasPorTarea.set(fila.tarea_id, []);
    entregasPorTarea.get(fila.tarea_id).push(fila);
  }

  await conPool(filas, 8, async (fila) => {
    try {
      const entregasPrevia = entregasPorTarea.get(fila.id) || [];
      if (debeOmitirSyncHitosAssign(entregasPrevia)) return;

      const huellaAntes = JSON.stringify(huellasAntes.get(fila.id) || []);
      const pagina = await cliente.pedir(fila.url);
      if (!pagina?.html || pagina.es_requiere_login) {
        lineasInforme.push(`No se pudo abrir el buzón «${fila.nombre}» en UGR Virtual.`);
        return;
      }
      const syncEnt = await sincronizarEntregasAssignDesdeHtml({
        cliente,
        db,
        tareaId: fila.id,
        alumnoId,
        alumnoNombre,
        html: pagina.html,
        baseUrl: UGR_BASE_URL
      });
      const { resumen, entregas } = syncEnt;
      const huellaDespues = await fingerprintEntregasAssign(db, fila.id, alumnoId);
      const huboCambioEntregas = huellaAntes !== huellaDespues;
      if (!entregas?.length) {
        if (huboCambioEntregas) {
          lineasInforme.push(`«${fila.nombre}»: sin hitos de entrega legibles en el campus.`);
        }
        return;
      }
      if (huboCambioEntregas) tareasEntregasActualizadas.push(fila.id);
      const partes = entregas
        .filter((e) => e.indiceEntrega != null)
        .map((e) => {
          const etiqueta = `entrega ${e.indiceEntrega}`;
          if (e.nota != null && !e.esActiva) return `${etiqueta}: nota ${e.nota}`;
          if (e.pendiente || e.esActiva) return `${etiqueta}: pendiente`;
          return etiqueta;
        });
      if (huboCambioEntregas && partes.length) {
        lineasInforme.push(`«${fila.nombre}» (${fila.materia}): ${partes.join('; ')}.`);
      }
      const sinNotaConDevolucion = entregas.some(
        (e) => e.indiceEntrega === 1 && !e.esActiva && e.nota == null
          && (e.archivos?.length || (e.comentarioProf?.length > 15))
      );
      if (huboCambioEntregas && sinNotaConDevolucion) {
        lineasInforme.push(
          `«${fila.nombre}»: entrega 1 con devolución en campus; si no ves la nota, abrí la devolución en UGR y volvé a sincronizar.`
        );
      }
      if (resumen?.notaParaTablero != null && resumen.entregada) {
        const item = {
          tareaId: fila.id,
          materia: fila.materia,
          nombre: fila.nombre,
          nota: String(resumen.notaParaTablero),
          yaEstaba: false
        };
        try {
          const escrito = await aplicarProgresoCampus({
            db,
            progreso: [{
              materiaId: fila.materia_id,
              materiaNombre: fila.materia,
              nombre: fila.nombre,
              id: fila.id,
              tabla: 'tareas',
              nota: resumen.notaParaTablero,
              entregada: true,
              forzar: true
            }],
            alumnoId,
            alumnoNombre
          });
          const cargada = escrito.cargadas?.[0];
          if (cargada) {
            item.yaEstaba = Boolean(cargada.yaEstaba);
            notasCargadas.push(item);
          }
        } catch (errorNota) {
          const detalle = String(errorNota?.message || 'nota').slice(0, 80);
          lineasInforme.push(`«${fila.nombre}»: entregas guardadas; no pudimos escribir la nota en el tablero (${detalle}).`);
        }
      } else if (resumen?.notaParaTablero != null && !resumen.entregada) {
        idsSinNota.push(fila.id);
      }
    } catch (error) {
      const detalle = String(error?.message || 'error').slice(0, 100);
      lineasInforme.push(`Error al leer entregas de «${fila.nombre}» (${detalle}).`);
    }
  });

  // Buzones sin nota: una sola borra batch de la nota vieja, en vez de una por buzón.
  if (idsSinNota.length > 0) {
    try {
      await db.execute({
        sql: `DELETE FROM notas_tareas WHERE tarea_id IN (${idsSinNota.map(() => '?').join(', ')}) AND (alumno_id = ? OR LOWER(alumno) = LOWER(?))`,
        args: [...idsSinNota, alumnoId, alumnoNombre || '']
      });
    } catch (error) {
      console.error('No se pudo limpiar la nota de buzones sin nota:', error?.message || error);
    }
  }

  return { lineasInforme, notasCargadas, tareas: filas.length, tareasEntregasActualizadas };
}


// Recorre los cursos del campus, los mapea contra las materias locales y
// devuelve las tareas nuevas que todavía no existen en la base.
export async function detectarTareasNuevas({ db, cliente, cursos: cursosDados, periodoId, alumnoId, alumnoNombre, mapeos: mapeosDados } = {}) {
  // 1) Materias locales (destino). Un período acota el match a esa cursada.
  const resMaterias = periodoId
    ? await db.execute({ sql: 'SELECT id, nombre FROM materias WHERE periodo_id = ? ORDER BY nombre', args: [periodoId] })
    : await db.execute('SELECT id, nombre FROM materias ORDER BY nombre');
  const materiasLocales = resMaterias.rows;

  // 2) Cursos del campus. Si el llamador ya armó el mapeo (las materias de la
  // carrera que cursa esa cuenta), no se vuelve a adivinar: se carga eso.
  const cursos = cursosDados || await listarCursosDelCampus(cliente);
  const mapeos = Array.isArray(mapeosDados) && mapeosDados.length > 0
    ? mapeosDados.filter((item) => item?.curso && item?.coincidencia?.materia?.id)
    : cursos.flatMap((curso) => {
      const coincidencia = coincidirMateria(curso.nombre, materiasLocales);
      return coincidencia ? [{ curso, coincidencia }] : [];
    });

  try {
    await moverTareasQueSonParciales({
      db,
      materiaIds: [...new Set(mapeos.map((item) => item.coincidencia.materia.id).filter(Boolean))]
    });
  } catch (error) {
    // Un fallo en el movimiento no frena el resto de la sincronización.
    console.error('No se pudieron mover tareas que son parciales:', error?.message || error);
  }

  // 3) OPTIMIZACIÓN: Cargar TODOS los datos DB de una vez antes del procesamiento
  // Esto reduce O(N) consultas a 3 consultas batch, mejorando drásticamente el rendimiento.
  const materiaIdsAMapear = mapeos.map((m) => m.coincidencia.materia.id).filter(Boolean);
  
  const [resTodasTareas, resTodosParciales, resTodosHorarios] = materiaIdsAMapear.length > 0
    ? await Promise.all([
        db.execute({ sql: `SELECT id, nombre, url, inicio, fin, materia_id FROM tareas WHERE materia_id IN (${materiaIdsAMapear.map(() => '?').join(', ')})`, args: materiaIdsAMapear }),
        db.execute({ sql: `SELECT id, nombre, fecha, url, materia_id FROM parciales WHERE materia_id IN (${materiaIdsAMapear.map(() => '?').join(', ')})`, args: materiaIdsAMapear }),
        db.execute({ sql: `SELECT dia, materia_id FROM horarios WHERE materia_id IN (${materiaIdsAMapear.map(() => '?').join(', ')}) AND alumno_id IS NULL`, args: materiaIdsAMapear }).catch(() => ({ rows: [] }))
      ])
    : [{ rows: [] }, { rows: [] }, { rows: [] }];

  // Crear maps de lookup por materia_id para acceso instantáneo sin queries adicionales
  const tareasPorMateria = new Map();
  for (const tarea of resTodasTareas.rows) {
    if (!tareasPorMateria.has(tarea.materia_id)) tareasPorMateria.set(tarea.materia_id, []);
    tareasPorMateria.get(tarea.materia_id).push(tarea);
  }
  
  const parcialesPorMateria = new Map();
  for (const parcial of resTodosParciales.rows) {
    if (!parcialesPorMateria.has(parcial.materia_id)) parcialesPorMateria.set(parcial.materia_id, []);
    parcialesPorMateria.get(parcial.materia_id).push(parcial);
  }
  
  const horariosPorMateria = new Map();
  for (const horario of resTodosHorarios.rows) {
    if (!horariosPorMateria.has(horario.materia_id)) horariosPorMateria.set(horario.materia_id, []);
    horariosPorMateria.get(horario.materia_id).push(horario.dia);
  }

  const detectadas = [];
  const yaCargadas = [];
  // Tareas locales que ya existen pero quedaron sin enlace: las cargamos en
  // esta misma pasada (backfill de la columna `url`).
  const urlsActualizar = [];
  // Parciales ya cargados que también quedaron sin enlace (los que se cargan
  // desde el cronograma no traen URL de UGR): se completan acá mismo.
  const urlsParcialesActualizar = [];
  // La fecha en que se toma cada parcial: el día que abre, en el horario de
  // clase. El cierre del campus es el mismo día y no se guarda aparte.
  const fechasTomaParciales = [];
  const fechasTareasRevisar = [];
  const notasIntento = [];

  // Los overviews de todos los cursos se piden en paralelo (concurrencia 8) y el
  // detalle de fechas se lee SOLO para las actividades que todavía no existen en
  // la base: un sync sin novedades no encadena un pedido HTTP por tarea (ese era
  // el motivo principal de la lentitud cuando no había nada nuevo que importar).
  const cursosConActividades = await conPool(mapeos, 8, async ({ curso, coincidencia }) => {
    try {
      const actividades = await extraerConsignasDeCurso(cliente, curso.id, { baseUrl: UGR_BASE_URL, rutas: UGR_RUTAS });
      return { curso, coincidencia, actividades };
    } catch {
      return null;
    }
  });

  await conPool(cursosConActividades, 8, async (resultado) => {
    if (!resultado) return;
    const { curso, coincidencia, actividades } = resultado;
    const tareasUnicas = (actividades || []).filter((t) => t?.id);
    const materiaId = coincidencia.materia.id;

    // OPTIMIZACIÓN: Datos cargados en memoria, sin queries adicionales
    const resExistentes = { rows: tareasPorMateria.get(materiaId) || [] };
    const resParciales = { rows: parcialesPorMateria.get(materiaId) || [] };
    const resHorarios = { rows: (horariosPorMateria.get(materiaId) || []).map((dia) => ({ dia })) };

    // Las tareas ya importadas no se vuelven a insertar; pero las de antes de
    // que existiera la columna `url` quedaron sin enlace, así que los
    // aprovechamos para completarlos con el link real a UGR Virtual. La clave
    // ignora el sufijo «(FORO)» que el usuario agrega a mano a los foros, y el
    // match por nombre tolera sufijos explicativos («(Video 5m)»), para que el
    // backfill también alcance a las actividades cargadas a mano.
    const existentesPorClave = new Map(
      resExistentes.rows.map((t) => [claveTareaParaEmparejar(t.nombre), t])
    );
    const filaExistente = (nombreFinal, tareaCampus) => {
      const clave = claveTareaParaEmparejar(nombreFinal);
      const porClave = existentesPorClave.get(clave);
      if (porClave) return porClave;
      const campus = { materiaId, nombre: nombreFinal, url: tareaCampus?.url || '', id: tareaCampus?.id };
      return resExistentes.rows.find((t) => coincidirActividadMoodle(
        { materiaId, nombre: t.nombre, url: t.url, id: t.id },
        campus
      )) || null;
    };

    // Exámenes ya cargados como parcial en VistaParciales: no son tareas a
    // insertar de nuevo. Moodle suele etiquetar el examen con la fecha del
    // anuncio («martes 9 de Junio …») que puede no ser la fecha real del evento
    // (martes 10 de Noviembre); y los parciales cargados por cronograma suelen
    // tener otro nombre que la actividad de Moodle. coincidirParcial() cubre
    // ambos casos (núcleo del nombre y misma fecha de fin en la misma materia).
    let horariosFlat = resHorarios.rows.map((h) => h.dia);

    // Lo ya cargado se vuelve a mirar: el profesor puede correr un vencimiento
    // o corregir una fecha. La actividad dice la fecha posta; los foros, que
    // no tienen plazo, se comparan con lo que traiga el índice.
    const candidatas = [];
    const aRevisar = [];
    for (const tarea of tareasUnicas) {
      if (!esNombreConsignaValido(tarea.nombre)) continue;
      const nombreFinal = normalizarNombre({ nombre: tarea.nombre, cursoNombre: curso.nombre });
      if (!esNombreConsignaValido(nombreFinal)) continue;
      const existente = filaExistente(nombreFinal, tarea);
      if (existente) {
        yaCargadas.push({
          materiaId: coincidencia.materia.id,
          materiaNombre: coincidencia.materia.nombre,
          nombre: nombreFinal
        });
        if (tarea.url) {
          const sinUrl = !String(existente.url || '').trim();
          const mejoraAssign = esUrlAssign(tarea.url) && !esUrlAssign(existente.url);
          if (sinUrl || mejoraAssign) {
            urlsActualizar.push({ id: existente.id, url: tarea.url, forzar: mejoraAssign });
          }
        }
        // La página de la actividad es la fecha que editó el profesor. El índice
        // a veces no trae la apertura, así que no alcanza para dar por buena
        // la que ya teníamos guardada.
        if (tarea.url && tarea.tipo !== 'foro') {
          const parcheIndice = fechasACorregir(existente, tarea);
          if (parcheIndice.inicio || parcheIndice.fin) {
            fechasTareasRevisar.push({
              id: existente.id,
              nombre: nombreFinal,
              materiaId: coincidencia.materia.id,
              materiaNombre: coincidencia.materia.nombre,
              ...parcheIndice
            });
          }
          if (actividadNecesitaDetalleFechas(existente, tarea)) {
            aRevisar.push({ tarea, nombreFinal, existente });
          }
        } else {
          const parche = fechasACorregir(existente, tarea);
          if (parche.inicio || parche.fin) {
            fechasTareasRevisar.push({
              id: existente.id,
              nombre: nombreFinal,
              materiaId: coincidencia.materia.id,
              materiaNombre: coincidencia.materia.nombre,
              ...parche
            });
          }
          if (alumnoId && tarea.notaCampus != null) {
            notasIntento.push({
              materiaId: coincidencia.materia.id,
              materiaNombre: coincidencia.materia.nombre,
              nombre: nombreFinal,
              id: existente.id,
              tabla: 'tareas',
              nota: tarea.notaCampus,
              entregada: true,
              forzar: true
            });
          }
        }
        continue;
      }
      candidatas.push({ tarea, nombreFinal });
    }

    // La apertura no viene en el índice: se lee del detalle de cada candidata,
    // en paralelo (concurrencia 4).
    const conFechas = await conPool([...candidatas, ...aRevisar], 4, async ({ tarea, nombreFinal, existente }) => {
      const fechas = await fechasDeDetalle({ cliente, tarea });
      const inicio = fechas.inicio || (tarea.inicio && tarea.inicio !== 'Sin fecha' ? tarea.inicio : 'Sin fecha');
      const fin = fechas.fin || (tarea.fin && tarea.fin !== 'Sin fecha' ? tarea.fin : 'Sin fecha');
      return { tarea, nombreFinal, existente, inicio, fin, notaIntento: fechas.notaIntento, entregada: fechas.entregada };
    });

    for (const { tarea, nombreFinal, existente, inicio, fin, notaIntento, entregada } of conFechas) {
      if (alumnoId && (notaIntento != null || entregada || tarea.entregada || tarea.notaCampus != null)) {
        const notaCampus = notaIntento != null ? notaIntento : tarea.notaCampus ?? null;
        notasIntento.push({
          materiaId: coincidencia.materia.id,
          materiaNombre: coincidencia.materia.nombre,
          nombre: nombreFinal,
          id: existente?.id || null,
          tabla: existente ? 'tareas' : 'nueva',
          nota: notaCampus,
          entregada: true,
          forzar: notaCampus != null
        });
      }
      if (existente) {
        const parche = fechasACorregir(existente, { inicio, fin });
        if (parche.inicio || parche.fin) {
          fechasTareasRevisar.push({
            id: existente.id,
            nombre: nombreFinal,
            materiaId: coincidencia.materia.id,
            materiaNombre: coincidencia.materia.nombre,
            ...parche
          });
        }
        continue;
      }
      // Ya está resuelto como parcial en VistaParciales: no se ofrece como tarea
      // nueva ni se intenta insertar. Además, si ese parcial quedó sin enlace
      // (los cargados por cronograma no traen URL), aprovechamos para completarlo
      // con el link real a UGR Virtual. El match es por núcleo del nombre (cubre
      // el «Examen PARCIAL …» con la fecha del anuncio en el rótulo) o, si no,
      // por la misma fecha de fin en la misma materia (cubre los parcialitos
      // cargados desde el cronograma con otro nombre, como el «Avance de medio
      // cursado» de Gestión de Activos).
      const fechaToma = fechaDeEvaluacion({ inicio, fin }, resHorarios.rows);
      const parcial = coincidirParcial({
        parciales: resParciales.rows,
        nombre: nombreFinal,
        fin: fechaToma || fin
      });
      if (parcial || (pareceEvaluacion(nombreFinal) && fechaToma)) {
        if (parcial) {
          // Si la actividad del campus (quiz, p. ej.) tiene una URL distinta a la
          // guardada, actualizamos el enlace: el parcial pudo haberse recreado con
          // otro id de módulo y la URL vieja queda 404 (no se puede leer la nota).
          if (tarea.url && tarea.url !== parcial.url) {
            urlsParcialesActualizar.push({ id: parcial.id, url: tarea.url });
          }
          if (fechaToma && parcial.fecha !== fechaToma) {
            fechasTomaParciales.push({ id: parcial.id, fin: fechaToma });
          }
        } else {
          detectadas.push({
            materiaId: coincidencia.materia.id,
            materiaNombre: coincidencia.materia.nombre,
            cursoNombre: curso.nombre,
            idMoodle: `moodle_${curso.id}_${tarea.id}`,
            nombre: nombreFinal,
            inicio: fechaToma,
            fin: fechaToma,
            unidad: tarea.unidad ?? null,
            conNota: tarea.conNota,
            tipo: tarea.tipo || inferirTipoTarea(nombreFinal),
            url: tarea.url || '',
            detalles: 'Importada desde UGR Virtual'
          });
        }
        continue;
      }
      detectadas.push({
        materiaId: coincidencia.materia.id,
        materiaNombre: coincidencia.materia.nombre,
        cursoNombre: curso.nombre,
        idMoodle: `moodle_${curso.id}_${tarea.id}`,
        nombre: nombreFinal,
        inicio,
        fin,
        unidad: tarea.unidad ?? null,
        conNota: tarea.conNota,
        tipo: tarea.tipo || inferirTipoTarea(nombreFinal),
        url: tarea.url || '',
        detalles: 'Importada desde UGR Virtual'
      });
    }
  });
  const ordenMaterias = new Map(mapeos.map((m, i) => [m.coincidencia.materia.id, i]));
  detectadas.sort((a, b) => ordenMaterias.get(a.materiaId) - ordenMaterias.get(b.materiaId));
  const separado = separarEvaluaciones(detectadas);

  const calendario = await completarDesdeCalendario({ cliente, db, mapeos, detectadas: separado.tareas, periodoId });
  const progreso = alumnoId
    ? await leerProgresoCampus({ cliente, db, mapeos, detectadas: [...separado.tareas, ...separado.parciales], alumnoId, alumnoNombre })
    : { progresoAlumno: [] };
  progreso.progresoAlumno = priorizarNotaDeUltimoIntento(progreso.progresoAlumno, notasIntento);

  const condicionesActualizadas = await completarCondicionesCampus({ db, cliente, mapeos });
  const fechasCalendario = (calendario.fechasParcialesActualizar || [])
    .filter((fila) => !fechasTomaParciales.some((toma) => toma.id === fila.id));
  const fechasTareas = new Map();
  for (const fila of calendario.fechasActualizar || []) {
    if (fila?.id) fechasTareas.set(fila.id, { ...fila });
  }
  for (const fila of fechasTareasRevisar) {
    const previa = fechasTareas.get(fila.id) || { id: fila.id };
    fechasTareas.set(fila.id, { ...previa, ...fila });
  }
  return {
    materiasLocales,
    cursos,
    mapeos,
    detectadas: separado.tareas,
    parcialesDetectados: separado.parciales,
    yaCargadas,
    urlsActualizar,
    urlsParcialesActualizar,
    ...calendario,
    fechasActualizar: [...fechasTareas.values()],
    fechasParcialesActualizar: [...fechasCalendario, ...fechasTomaParciales],
    condicionesActualizadas,
    ...progreso
  };
}

// El calendario del curso trae las clases y los vencimientos que el overview no
// muestra. Completa fechas vacías o distintas y arma el cronograma que falta.
export async function moverTareasQueSonParciales({ db, materiaIds }) {
  const idsMaterias = [...new Set((materiaIds || []).filter(Boolean))];
  if (idsMaterias.length === 0) return 0;
  // Toda la entrada en 3 consultas batch, en vez de 3 por materia.
  const [resTareas, resParciales, resHorarios] = idsMaterias.length > 0
    ? await Promise.all([
        db.execute({
          sql: `SELECT id, nombre, inicio, fin, url, detalles, materia_id FROM tareas WHERE materia_id IN (${idsMaterias.map(() => '?').join(', ')})`,
          args: idsMaterias
        }),
        db.execute({
          sql: `SELECT id, nombre, fecha, url, materia_id FROM parciales WHERE materia_id IN (${idsMaterias.map(() => '?').join(', ')})`,
          args: idsMaterias
        }),
        db.execute({
          sql: `SELECT dia, materia_id FROM horarios WHERE materia_id IN (${idsMaterias.map(() => '?').join(', ')}) AND alumno_id IS NULL`,
          args: idsMaterias
        }).catch(() => ({ rows: [] }))
      ])
    : [{ rows: [] }, { rows: [] }, { rows: [] }];
  const agruparPorMateria = (rows) => {
    const mapa = new Map();
    for (const fila of rows || []) {
      if (!mapa.has(fila.materia_id)) mapa.set(fila.materia_id, []);
      mapa.get(fila.materia_id).push(fila);
    }
    return mapa;
  };
  const tareasPorMateria = agruparPorMateria(resTareas.rows);
  const parcialesPorMateria = agruparPorMateria(resParciales.rows);
  const horariosPorMateria = agruparPorMateria(resHorarios.rows);
  const claveNotaParcial = (parcialId, alumnoId, alumno) =>
    `${parcialId}|${String(alumnoId || '').toLowerCase()}|${String(alumno || '').toLowerCase()}`;

  let movidas = 0;
  const escrituras = [];
  const tareasAMover = [];
  for (const materiaId of idsMaterias) {
    const parcialesMateria = parcialesPorMateria.get(materiaId) || [];
    const horariosDia = (horariosPorMateria.get(materiaId) || []).map((fila) => fila.dia);
    for (const tarea of tareasPorMateria.get(materiaId) || []) {
      if (!actividadEsParcialDeCursada(tarea)) continue;
      const fecha = fechaDeEvaluacion(tarea, horariosDia);
      if (!fecha) continue;
      let parcial = coincidirParcial({ parciales: parcialesMateria, nombre: tarea.nombre, fin: fecha });
      if (!parcial) {
        const id = `parcial_${randomUUID()}`;
        parcial = { id, nombre: tarea.nombre, fecha };
        parcialesMateria.push(parcial);
        escrituras.push({
          sql: 'INSERT INTO parciales (id, materia_id, nombre, fecha, detalles, url) VALUES (?, ?, ?, ?, ?, ?)',
          args: [id, materiaId, String(tarea.nombre).slice(0, 100), fecha, tarea.detalles || 'Importada desde UGR Virtual', tarea.url || '']
        });
      }
      movidas += 1;
      tareasAMover.push({ tarea, parcial });
    }
  }
  // Las notas que estaban en la tarea vieja se migran al nuevo parcial:
  // dos lecturas batch en vez de una por fila.
  const idsTarea = [...new Set(tareasAMover.map(({ tarea }) => tarea.id))];
  const idsParcial = [...new Set(tareasAMover.map(({ parcial }) => parcial.id))];
  const [resNotas, resNotasParciales] = idsTarea.length > 0 && idsParcial.length > 0
    ? await Promise.all([
        db.execute({ sql: `SELECT tarea_id, alumno_id, alumno, nota FROM notas_tareas WHERE tarea_id IN (${idsTarea.map(() => '?').join(', ')})`, args: idsTarea }),
        db.execute({ sql: `SELECT parcial_id, alumno_id, alumno FROM notas_parciales WHERE parcial_id IN (${idsParcial.map(() => '?').join(', ')})`, args: idsParcial })
      ])
    : [{ rows: [] }, { rows: [] }];
  const yaConNota = new Set(resNotasParciales.rows.map((fila) => claveNotaParcial(fila.parcial_id, fila.alumno_id, fila.alumno)));
  const yaPlanificadas = new Set();
  for (const { tarea, parcial } of tareasAMover) {
    for (const nota of resNotas.rows.filter((fila) => fila.tarea_id === tarea.id)) {
      const clave = claveNotaParcial(parcial.id, nota.alumno_id, nota.alumno);
      if (yaConNota.has(clave) || yaPlanificadas.has(clave)) continue;
      yaPlanificadas.add(clave);
      escrituras.push({
        sql: 'INSERT INTO notas_parciales (id, parcial_id, alumno_id, alumno, nota) VALUES (?, ?, ?, ?, ?)',
        args: [`nota_${parcial.id}_${nota.alumno_id || nota.alumno}`, parcial.id, nota.alumno_id || '', nota.alumno || '', nota.nota]
      });
    }
  }
  // Si la tarea no tenía grupo, estas borradas no tocan nada.
  for (const sql of [
    `DELETE FROM integrantes_tareas WHERE tarea_id IN (${idsTarea.map(() => '?').join(', ')})`,
    `DELETE FROM grupos_tareas WHERE tarea_id IN (${idsTarea.map(() => '?').join(', ')})`
  ]) {
    try {
      await db.execute({ sql, args: idsTarea });
    } catch {
      // Sin grupo (o sin tabla) no hay nada que borrar.
    }
  }
  if (idsTarea.length > 0) {
    escrituras.push(
      { sql: `DELETE FROM completadas WHERE tarea_id IN (${idsTarea.map(() => '?').join(', ')})`, args: idsTarea },
      { sql: `DELETE FROM notas_tareas WHERE tarea_id IN (${idsTarea.map(() => '?').join(', ')})`, args: idsTarea },
      { sql: `DELETE FROM tareas WHERE id IN (${idsTarea.map(() => '?').join(', ')})`, args: idsTarea }
    );
  }
  if (escrituras.length > 0) await db.batch(escrituras, 'write');
  return movidas;
}

// Si la materia todavía no dice cómo se regulariza y cómo se promociona, se lee
// la metodología del aula. Lo que ya estaba cargado no se pisa.
export async function completarCondicionesCampus({ db, cliente, mapeos }) {
  // Una sola consulta para todas las materias: solo las que no traen
  // condiciones se van a leer del campus.
  const idsMateria = [...new Set((mapeos || []).map((mapeo) => mapeo?.coincidencia?.materia?.id).filter(Boolean))];
  const sinCondiciones = new Set(idsMateria);
  if (idsMateria.length > 0) {
    const res = await db.execute({
      sql: `SELECT id, condiciones FROM materias WHERE id IN (${idsMateria.map(() => '?').join(', ')})`,
      args: idsMateria
    });
    for (const fila of res.rows || []) if (String(fila.condiciones || '').trim()) sinCondiciones.delete(fila.id);
  }
  const pendientes = (mapeos || []).flatMap((mapeo) => {
    const materiaId = mapeo?.coincidencia?.materia?.id;
    const cursoId = mapeo?.curso?.id;
    return materiaId && cursoId && sinCondiciones.has(materiaId) ? [{ materiaId, cursoId }] : [];
  });
  const hechas = [];
  await conPool(pendientes, 8, async ({ materiaId, cursoId }) => {
    try {
      const condiciones = await leerCondicionesDeCurso(cliente, cursoId);
      if (!condiciones) return;
      const resultado = await db.execute({
        sql: `UPDATE materias
              SET condiciones = ?,
                  regla_promocion = ?,
                  nota_minima_regularizar = COALESCE(?, nota_minima_regularizar),
                  nota_minima_promocionar = COALESCE(?, nota_minima_promocionar)
              WHERE id = ? AND (condiciones IS NULL OR TRIM(condiciones) = '')`,
        args: [condiciones.condiciones, condiciones.regla, condiciones.regularizar, condiciones.promocionar, materiaId]
      });
      if (Number(resultado.rowsAffected || 0) > 0) hechas.push(materiaId);
    } catch {
      // Una metodología ilegible no frena el resto de la sincronización.
    }
  });
  return hechas.length;
}

async function leerCondicionesDeCurso(cliente, cursoId) {
  const pagina = await cliente.pedir(UGR_RUTAS.curso(cursoId));
  const enlaces = extraerEnlacesDeCursada(pagina.html);
  const orden = [
    ...enlaces.filter((enlace) => enlace.tipo === 'metodologia'),
    ...enlaces.filter((enlace) => enlace.tipo === 'programa')
  ];
  for (const enlace of orden) {
    const recurso = await cliente.pedir(enlace.href);
    const archivo = urlArchivoDeRecurso(recurso.html);
    if (!archivo) continue;
    // El archivo puede ser un PDF grande: tope de 30s para que un CDN colgado
    // no se quede agarrando un worker del pool.
    const control = new AbortController();
    const temporizador = setTimeout(() => control.abort(), 30000);
    let respuesta;
    try {
      respuesta = await fetch(archivo, {
        headers: {
          Cookie: cabeceraCookies(cliente.jar),
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; tareasUGR-sync/0.1)'
        },
        signal: control.signal
      });
    } catch {
      clearTimeout(temporizador);
      continue;
    }
    clearTimeout(temporizador);
    if (!respuesta.ok) continue;
    const texto = textoDeArchivoCampus(Buffer.from(await respuesta.arrayBuffer()));
    const condiciones = interpretarCondiciones(texto);
    if (condiciones) return condiciones;
  }
  return null;
}

async function completarDesdeCalendario({ cliente, db, mapeos, detectadas, periodoId }) {
  // Las materias que ya tienen cronograma oficial o manual no se re-consultan en el campus.
  const idsMateria = [...new Set((mapeos || []).map((mapeo) => mapeo?.coincidencia?.materia?.id).filter(Boolean))];
  const yaConCronograma = new Set();
  if (idsMateria.length > 0) {
    const ya = await db.execute({
      sql: `SELECT DISTINCT materia_id FROM cronograma_eventos WHERE materia_id IN (${idsMateria.map(() => '?').join(', ')}) AND origen IN ('manual', 'oficial')`,
      args: idsMateria
    });
    for (const fila of ya.rows || []) yaConCronograma.add(fila.materia_id);
  }
  const pendientes = (mapeos || []).filter((mapeo) => {
    const materiaId = mapeo?.coincidencia?.materia?.id;
    return materiaId && !yaConCronograma.has(materiaId);
  });
  // El periodo se usa en todos los cursos: una sola consulta, afuera del pool.
  const periodo = periodoId
    ? await db.execute({ sql: 'SELECT anio, cuatrimestre FROM periodos WHERE id = ?', args: [periodoId] })
    : { rows: [] };
  const anio = Number(periodo.rows[0]?.anio) || new Date().getFullYear();
  const cuatrimestre = Number(periodo.rows[0]?.cuatrimestre) || 2;
  const paginas = await conPool(pendientes, 8, async ({ curso, coincidencia }) => {
    try {
      const proximos = await cliente.pedir(UGR_RUTAS.calendarioCurso(curso.id));
      const eventos = extraerEventosCalendario(proximos.html);
      // Solo los meses vigentes: los pasados son inmutables en el campus.
      const meses = await conPool(timestampsMesesActivosDelPeriodo(anio, cuatrimestre), 4, async (time) => {
        const pagina = await cliente.pedir(UGR_RUTAS.calendarioMes(curso.id, time));
        return extraerEventosCalendario(pagina.html);
      });
      for (const extra of meses.flat()) eventos.push(extra);
      return { materiaId: coincidencia.materia.id, eventos };
    } catch {
      return null;
    }
  });

  const eventosCalendario = [];
  const horariosNuevos = [];
  const parchesTareas = new Map();
  const parchesParciales = new Map();

  // Actividades y horarios de cada materia en batch, en vez de 3 consultas por curso.
  const idsConEventos = [...new Set(paginas.filter(Boolean).map((pagina) => pagina.materiaId))];
  const [resTareasCal, resParcialesCal, resHorariosCal] = idsConEventos.length > 0
    ? await Promise.all([
        db.execute({ sql: `SELECT id, nombre, inicio, fin, materia_id FROM tareas WHERE materia_id IN (${idsConEventos.map(() => '?').join(', ')})`, args: idsConEventos }),
        db.execute({ sql: `SELECT id, nombre, fecha, materia_id FROM parciales WHERE materia_id IN (${idsConEventos.map(() => '?').join(', ')})`, args: idsConEventos }),
        db.execute({
          sql: `SELECT dia, materia_id, hora_inicio AS horaInicio, hora_fin AS horaFin FROM horarios WHERE materia_id IN (${idsConEventos.map(() => '?').join(', ')}) AND alumno_id IS NULL`,
          args: idsConEventos
        }).catch(() => ({ rows: [] }))
      ])
    : [{ rows: [] }, { rows: [] }, { rows: [] }];
  const porMateria = (rows) => {
    const mapa = new Map();
    for (const fila of rows || []) {
      if (!mapa.has(fila.materia_id)) mapa.set(fila.materia_id, []);
      mapa.get(fila.materia_id).push(fila);
    }
    return mapa;
  };
  const tareasCalPorMateria = porMateria(resTareasCal.rows);
  const parcialesCalPorMateria = porMateria(resParcialesCal.rows);
  const horariosCalPorMateria = porMateria(resHorariosCal.rows);

  for (const pagina of paginas) {
    if (!pagina) continue;
    const tareas = tareasCalPorMateria.get(pagina.materiaId) || [];
    const parciales = parcialesCalPorMateria.get(pagina.materiaId) || [];
    const actividades = [
      ...tareas.map((fila) => ({ id: fila.id, nombre: fila.nombre, tabla: 'tareas', inicio: fila.inicio, fin: fila.fin })),
      ...parciales.map((fila) => ({ id: fila.id, nombre: fila.nombre, tabla: 'parciales', fin: fila.fecha })),
      ...detectadas.filter((item) => item.materiaId === pagina.materiaId).map((item) => ({
        id: item.idMoodle, nombre: item.nombre, tabla: 'nueva', inicio: item.inicio, fin: item.fin
      }))
    ];
    const clasificado = clasificarEventosCalendario({
      eventos: pagina.eventos,
      actividades,
      materiaId: pagina.materiaId
    });
    const horariosDeLaMateria = [
      ...(horariosCalPorMateria.get(pagina.materiaId) || []).map((fila) => ({
        dia: Number(fila.dia),
        horaInicio: String(fila.horaInicio),
        horaFin: String(fila.horaFin)
      })),
      ...clasificado.horarios
    ];
    eventosCalendario.push(...ajustarClasesAlHorario(clasificado.cronograma, horariosDeLaMateria));
    horariosNuevos.push(...clasificado.horarios);
    for (const fecha of clasificado.fechas) {
      if (fecha.tabla === 'nueva') {
        const nueva = detectadas.find((item) => item.idMoodle === fecha.id);
        if (!nueva) continue;
        if (fecha.campo === 'inicio' && (!nueva.inicio || nueva.inicio === 'Sin fecha')) nueva.inicio = fecha.fecha;
        if (fecha.campo === 'fin' && (!nueva.fin || nueva.fin === 'Sin fecha')) nueva.fin = fecha.fecha;
        continue;
      }
      if (fecha.tabla === 'parciales' && fecha.campo !== 'inicio') continue;
      const destino = fecha.tabla === 'parciales' ? parchesParciales : parchesTareas;
      const actual = destino.get(fecha.id) || { id: fecha.id };
      const guardada = actividades.find((item) => item.id === fecha.id);
      const previa = fecha.campo === 'inicio' && fecha.tabla !== 'parciales'
        ? guardada?.inicio
        : guardada?.fin;
      if (fecha.fecha && previa !== fecha.fecha) {
        const campo = fecha.tabla === 'parciales' ? 'fin' : (fecha.campo === 'inicio' ? 'inicio' : 'fin');
        actual[campo] = fecha.fecha;
        destino.set(fecha.id, actual);
      }
    }
  }

  return {
    eventosCalendario,
    horariosNuevos,
    fechasActualizar: [...parchesTareas.values()],
    fechasParcialesActualizar: [...parchesParciales.values()]
  };
}

// Las materias de la cursada del alumno que todavía pueden tener una nota
// sin cargar en la base: tareas con nota sin nota registrada, parciales sin
// nota registrada o tareas detectadas en esta pasada (su nota puede no
// estar aún en la base). Devuelve null si no se pudo determinar (base vieja):
// en ese caso se mide toda la cursada, como antes.
async function materiasConPendientesDeNota({ db, mapeos, detectadas, alumnoId, alumnoNombre }) {
  const idsMateria = [...new Set(mapeos.map((m) => m.coincidencia.materia.id).filter(Boolean))];
  if (idsMateria.length === 0) return new Set();
  const nombres = new Set([String(alumnoNombre || '').trim()].filter(Boolean));
  if (alumnoId) {
    try {
      const fila = await db.execute({ sql: 'SELECT nombre FROM alumnos WHERE id = ?', args: [alumnoId] });
      const guardado = String(fila.rows[0]?.nombre || '').trim();
      if (guardado) nombres.add(guardado);
    } catch {
      // Sin tabla de alumnos no se puede completar el nombre: alcanza el del llamante.
    }
  }
  const nombreEnBase = [...nombres][0] || '';
  const set = new Set();
  try {
    const tareas = await db.execute({
      sql: `SELECT t.materia_id FROM tareas t
            WHERE t.materia_id IN (${idsMateria.map(() => '?').join(', ')}) AND t.con_nota = 1
              AND NOT EXISTS (
                SELECT 1 FROM notas_tareas nt
                WHERE nt.tarea_id = t.id
                  AND (nt.alumno_id = ? OR LOWER(nt.alumno) = LOWER(?))
              )`,
      args: [...idsMateria, alumnoId, nombreEnBase]
    });
    for (const fila of tareas.rows || []) set.add(fila.materia_id);
    const parciales = await db.execute({
      sql: `SELECT p.materia_id FROM parciales p
            WHERE p.materia_id IN (${idsMateria.map(() => '?').join(', ')})
              AND NOT EXISTS (
                SELECT 1 FROM notas_parciales np
                WHERE np.parcial_id = p.id
                  AND (np.alumno_id = ? OR LOWER(np.alumno) = LOWER(?))
              )`,
      args: [...idsMateria, alumnoId, nombreEnBase]
    });
    for (const fila of parciales.rows || []) set.add(fila.materia_id);
  } catch {
    return null;
  }
  // Una tarea nueva de esta pasada puede traer nota en la libreta que la base
  // todavía no conoce: su materia queda con pendiente hasta que se cargue.
  for (const item of detectadas || []) {
    if (item?.materiaId) set.add(item.materiaId);
  }
  return set;
}

async function leerProgresoCampus({ cliente, db, mapeos, detectadas, alumnoId, alumnoNombre }) {
  const nombreMateriaPorId = new Map(
    mapeos.map((m) => [m.coincidencia.materia.id, m.coincidencia.materia.nombre || ''])
  );
  // Si todas las notas ya están cargadas, la libreta no agrega nada: se
  // saltea el pedido por materia (es la lectura que más pesaba del sync).
  const pendientes = await materiasConPendientesDeNota({ db, mapeos, detectadas, alumnoId, alumnoNombre });
  const mapeosConPendientes = pendientes
    ? mapeos.filter((m) => pendientes.has(m.coincidencia.materia.id))
    : mapeos;
  const libretas = await conPool(mapeosConPendientes, 8, async ({ curso, coincidencia }) => {
    const materiaId = coincidencia.materia.id;
    try {
      const pagina = await cliente.pedir(UGR_RUTAS.libreta(curso.id));
      return { materiaId, notas: extraerNotasDeLibreta(pagina.html) };
    } catch {
      return { materiaId, notas: [] };
    }
  });
  // Tareas y parciales de todas las materias en dos consultas batch, en vez
  // de dos por libreta.
  const idsMateria = [...new Set((mapeos || []).map((mapeo) => mapeo.coincidencia.materia.id).filter(Boolean))];
  const [resTareasProgreso, resParcialesProgreso] = idsMateria.length > 0
    ? await Promise.all([
        db.execute({ sql: `SELECT id, nombre, materia_id FROM tareas WHERE materia_id IN (${idsMateria.map(() => '?').join(', ')})`, args: idsMateria }),
        db.execute({ sql: `SELECT id, nombre, fecha, materia_id FROM parciales WHERE materia_id IN (${idsMateria.map(() => '?').join(', ')})`, args: idsMateria })
      ])
    : [{ rows: [] }, { rows: [] }];
  const porMateria = (rows) => {
    const mapa = new Map();
    for (const fila of rows || []) {
      if (!mapa.has(fila.materia_id)) mapa.set(fila.materia_id, []);
      mapa.get(fila.materia_id).push(fila);
    }
    return mapa;
  };
  const tareasProgresoPorMateria = porMateria(resTareasProgreso.rows);
  const parcialesProgresoPorMateria = porMateria(resParcialesProgreso.rows);
  const progresoAlumno = [];
  for (const libreta of libretas) {
    if (!libreta?.materiaId) continue;
    const tareas = tareasProgresoPorMateria.get(libreta.materiaId) || [];
    const parciales = parcialesProgresoPorMateria.get(libreta.materiaId) || [];
    for (const item of libreta.notas) {
      const tarea = tareas.find((fila) => coincidirNombreTarea(fila.nombre, item.nombre))
        || detectadas.find((fila) => fila.materiaId === libreta.materiaId && coincidirNombreTarea(fila.nombre, item.nombre));
      const parcial = parciales.find((fila) => coincidirNombreTarea(fila.nombre, item.nombre));
      if (tarea) {
        progresoAlumno.push({
          alumnoId,
          materiaId: libreta.materiaId,
          materiaNombre: item.materiaNombre,
          nombre: item.nombre,
          tabla: tarea.id ? 'tareas' : 'nueva',
          id: tarea.id || tarea.idMoodle,
          nota: item.nota,
          entregada: true,
          // La libreta ya implica corrección; los foros no pasan por «entregada» en completadas.
          forzar: item.nota != null
        });
      }
      if (parcial) {
        progresoAlumno.push({
          alumnoId,
          materiaId: libreta.materiaId,
          materiaNombre: item.materiaNombre || nombreMateriaPorId.get(libreta.materiaId) || '',
          nombre: item.nombre,
          tabla: 'parciales',
          id: parcial.id,
          fecha: parcial.fecha,
          nota: item.nota,
          entregada: true,
          forzar: item.nota != null
        });
      }
    }
  }
  return { progresoAlumno };
}

// Inserta las tareas detectadas en la base. Si otra sync ya cargó la misma
// consigna en esa materia, se omite: no se duplica. Devuelve cuántas insertó.
export async function insertarTareasDetectadas({ db, detectadas }) {
  const lista = Array.isArray(detectadas) ? detectadas : [];
  if (lista.length === 0) return 0;
  const materiaIds = [...new Set(lista.map((tarea) => tarea.materiaId).filter(Boolean))];
  const existentes = [];
  for (const materiaId of materiaIds) {
    const res = await db.execute({
      sql: 'SELECT materia_id, nombre, url FROM tareas WHERE materia_id = ?',
      args: [materiaId]
    });
    for (const fila of res.rows) {
      existentes.push({ materiaId: fila.materia_id, nombre: fila.nombre, url: fila.url || '' });
    }
  }
  const { nuevas } = filtrarTareasDuplicadas(lista, existentes);
  const inserts = nuevas.map((t) => ({
    sql: 'INSERT INTO tareas (id, materia_id, nombre, inicio, fin, detalles, unidad, con_nota, tipo, url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    args: [
      `t_${randomUUID()}`,
      t.materiaId,
      t.nombre,
      t.inicio || 'Sin fecha',
      t.fin || 'Sin fecha',
      t.detalles || 'Importada desde UGR Virtual',
      t.unidad ?? null,
      t.conNota ? 1 : 0,
      t.tipo || 'actividad',
      t.url || ''
    ]
  }));

  if (inserts.length === 0) return 0;
  await db.batch(inserts, 'write');
  await replicarGruposParaEntregasNuevas(db, nuevas, inserts);
  return inserts.length;
}

// --- Replicación de grupos para entregas numeradas importadas del campus ---
// Importación diferida: grupos-tareas.ts es TypeScript y puede no estar
// disponible en todos los contextos (CLI, server actions, pruebas mínimas).
let _moduloGruposTareas = null;
async function moduloGruposTareas() {
  if (!_moduloGruposTareas) {
    _moduloGruposTareas = await import('../../src/lib/grupos-tareas.ts');
  }
  return _moduloGruposTareas;
}

/**
 * Después de insertar tareas nuevas, busca las que son entregas numeradas
 * (2da, 3ra, etc.) e intenta copiar los grupos de la entrega anterior que
 * tenga grupos cargados (típicamente la "Primera Entrega"). Así los alumnos
 * no tienen que rearmar equipos en cada nueva entrega del trabajo práctico.
 *
 * Si las tablas de grupos no existen (esquema mínimo) o el módulo no se
 * puede cargar, no hace nada: es una mejora opcional sobre la inserción.
 */
async function replicarGruposParaEntregasNuevas(db, nuevas, inserts) {
  let numeroEntregaDeNombre, copiarGruposDePrimeraEntrega;
  try {
    ({ numeroEntregaDeNombre, copiarGruposDePrimeraEntrega } = await moduloGruposTareas());
  } catch {
    return;
  }
  for (let i = 0; i < nuevas.length; i++) {
    const nombre = String(nuevas[i]?.nombre || '');
    const numero = numeroEntregaDeNombre(nombre);
    if (!numero || numero < 2) continue;
    const tareaId = inserts[i].args[0];
    const materiaId = nuevas[i].materiaId;
    if (!materiaId) continue;
    try {
      const copia = await copiarGruposDePrimeraEntrega(db, materiaId, tareaId);
      if (copia.gruposCopiados > 0) {
        try {
          await db.execute({
            sql: 'UPDATE tareas SET grupal = 1 WHERE id = ?',
            args: [tareaId]
          });
        } catch {
          // La columna 'grupal' puede no existir en esquemas de prueba mínimos.
        }
      }
    } catch {
      // Las tablas grupos_tareas / integrantes_tareas pueden no existir.
    }
  }
}

function esEventoCronogramaParcial(evento) {
  const tipo = String(evento?.tipo || '').toLowerCase();
  const titulo = String(evento?.titulo || '').trim();
  const detalles = String(evento?.detalles || '').trim();
  if (!titulo || tipo === 'sin_clases' || tipo === 'examen_final') return false;
  if (tipo === 'clase' || tipo === 'consulta' || tipo === 'entrega' || tipo === 'exposición') return false;
  if (esExamenFinalDelCronograma(titulo)) return false;
  if (/parcial\s*\(\s*opcional/i.test(titulo)) return false;
  if (tituloPareceClaseDePlan(titulo)) return false;
  if (tipo !== 'examen') return false;
  if (/^parcial$/i.test(titulo)) return false;
  if (textoPareceColumnasFusionadas(`${titulo} ${detalles}`)) return false;
  return pareceParcialCuatrimestre(titulo);
}

function nombreParcialDesdeEventoCronograma(evento) {
  const titulo = String(evento?.titulo || '').trim();
  if (titulo) return titulo.slice(0, 100);
  return 'Parcial';
}

/** Crea filas en `parciales` a partir del plan (cronograma_eventos tipo examen) cuando Moodle no tiene la actividad. */
export async function promoverParcialesDesdeCronograma({ db, materiaIds }) {
  const ids = [...new Set((materiaIds || []).filter(Boolean))];
  if (!ids.length) return { insertadas: 0, insertadasItems: [] };
  const insertadasItems = [];
  let insertadas = 0;

  // Batch fetch: traer TODOS los eventos y parciales de una sola query
  const placeholders = ids.map(() => '?').join(',');
  const [resEventos, resParciales] = await Promise.all([
    db.execute({
      sql: `SELECT fecha, titulo, detalles, url, tipo, materia_id FROM cronograma_eventos WHERE materia_id IN (${placeholders})`,
      args: ids
    }),
    db.execute({
      sql: `SELECT id, nombre, fecha, url, materia_id FROM parciales WHERE materia_id IN (${placeholders})`,
      args: ids
    })
  ]);

  const eventosPorMateria = new Map();
  for (const fila of resEventos.rows) {
    const arr = eventosPorMateria.get(fila.materia_id) || [];
    arr.push(fila);
    eventosPorMateria.set(fila.materia_id, arr);
  }
  const parcialesPorMateria = new Map();
  for (const fila of resParciales.rows) {
    const arr = parcialesPorMateria.get(fila.materia_id) || [];
    arr.push(fila);
    parcialesPorMateria.set(fila.materia_id, arr);
  }

  const escrituras = [];
  for (const materiaId of ids) {
    const eventos = eventosPorMateria.get(materiaId) || [];
    const listaParciales = [...(parcialesPorMateria.get(materiaId) || [])];

    for (const evento of eventos) {
      if (!esEventoCronogramaParcial(evento)) continue;
      const fecha = String(evento.fecha || '').slice(0, 10);
      if (!fecha) continue;
      const nombre = nombreParcialDesdeEventoCronograma(evento);
      if (coincidirParcial({ parciales: listaParciales, nombre, fin: fecha })) continue;

      const id = `parcial_${randomUUID()}`;
      const detalles = String(evento.detalles || '').trim()
        || 'Fecha del cronograma académico (sin actividad equivalente en UGR Virtual).';
      escrituras.push({
        sql: 'INSERT INTO parciales (id, materia_id, nombre, fecha, detalles, url) VALUES (?, ?, ?, ?, ?, ?)',
        args: [id, materiaId, nombre, fecha, detalles.slice(0, 500), evento.url || '']
      });
      listaParciales.push({ id, nombre, fecha, url: evento.url || '' });
      insertadas += 1;
      insertadasItems.push({ materiaId, nombre, fecha });
    }
  }
  if (escrituras.length > 0) await db.batch(escrituras, 'write');
  return { insertadas, insertadasItems };
}

export async function insertarParcialesSiFaltan({ db, detectadas }) {
  const lista = Array.isArray(detectadas) ? detectadas : [];
  const validas = lista.filter((item) => item?.materiaId && item?.nombre && item?.fin);
  if (!validas.length) return { insertadas: 0, omitidas: [], insertadasItems: [] };

  // Batch fetch: traer TODOS los parciales existentes de una sola query
  const materiaIds = [...new Set(validas.map((item) => item.materiaId))];
  const placeholders = materiaIds.map(() => '?').join(',');
  const res = await db.execute({
    sql: `SELECT id, nombre, fecha, materia_id FROM parciales WHERE materia_id IN (${placeholders})`,
    args: materiaIds
  });
  const existentesPorMateria = new Map();
  for (const fila of res.rows) {
    const arr = existentesPorMateria.get(fila.materia_id) || [];
    arr.push(fila);
    existentesPorMateria.set(fila.materia_id, arr);
  }

  const escrituras = [];
  const omitidas = [];
  const vistas = [];
  const insertadasItems = [];

  for (const item of validas) {
    const existentes = [...(existentesPorMateria.get(item.materiaId) || []), ...vistas.filter((fila) => fila.materia_id === item.materiaId)];
    if (coincidirParcial({ parciales: existentes, nombre: item.nombre, fin: item.fin })) {
      omitidas.push(item);
      continue;
    }
    const id = `parcial_${randomUUID()}`;
    escrituras.push({
      sql: 'INSERT INTO parciales (id, materia_id, nombre, fecha, detalles, url) VALUES (?, ?, ?, ?, ?, ?)',
      args: [id, item.materiaId, String(item.nombre).slice(0, 100), item.fin, item.detalles || 'Importada desde UGR Virtual', item.url || '']
    });
    vistas.push({ materia_id: item.materiaId, nombre: item.nombre, fecha: item.fin });
    insertadasItems.push({
      materiaId: item.materiaId,
      materiaNombre: item.materiaNombre || '',
      nombre: item.nombre
    });
  }
  if (escrituras.length > 0) await db.batch(escrituras, 'write');
  return { insertadas: escrituras.length, omitidas, insertadasItems };
}

// Completa la columna `url` de tareas que ya existían en la base (por ejemplo,
// importadas con una versión anterior que todavía no guardaba el enlace).
// Acepta una lista de { id, url } y devuelve cuántas actualizó.
export async function actualizarUrlsTareas({ db, urlsActualizar }) {
  if (!Array.isArray(urlsActualizar) || urlsActualizar.length === 0) return 0;
  const updates = urlsActualizar
    .filter(({ id, url }) => id && url)
    .map(({ id, url, forzar }) => (
      forzar
        ? { sql: 'UPDATE tareas SET url = ? WHERE id = ?', args: [url, id] }
        : { sql: 'UPDATE tareas SET url = ? WHERE id = ? AND (url IS NULL OR TRIM(url) = ?)', args: [url, id, ''] }
    ));
  if (updates.length === 0) return 0;
  await db.batch(updates, 'write');
  return updates.length;
}

// Completa la columna `url` de parciales que ya existían en la base. Los
// parciales que se cargan desde el cronograma nacen sin enlace a UGR; el sync
// los detecta cuando la misma actividad aparece en Moodle y completa el link
// para que «Ver en UGR» funcione también en Parciales y en Estado por Alumno.
// Acepta una lista de { id, url } y devuelve cuántas actualizó.
export async function aplicarComplementoCampus({ db, detectado, alumnoId, alumnoNombre, materiaIds } = {}) {
  if (!detectado) return { eventos: 0, horarios: 0, fechas: 0, notas: 0, notasCargadas: [], pendientesEntrega: [], parcialesDesdeCronograma: 0 };
  const eventos = await insertarEventosCronograma({ db, eventos: detectado.eventosCalendario || [] });
  const horarios = await insertarHorariosDetectados({ db, horarios: detectado.horariosNuevos || [] });
  const fechas = await actualizarFechasCampus({
    db,
    tareas: detectado.fechasActualizar,
    parciales: detectado.fechasParcialesActualizar
  });
  const idsMaterias = [...new Set([
    ...(materiaIds || []),
    ...(detectado.materiaIds || []),
    ...(detectado.eventosCalendario || []).map((e) => e.materiaId),
    ...(detectado.parcialesDetectados || []).map((p) => p.materiaId)
  ].filter(Boolean))];
  const parcialesCron = await promoverParcialesDesdeCronograma({ db, materiaIds: idsMaterias });
  const progreso = alumnoId
    ? await aplicarProgresoCampus({ db, progreso: detectado.progresoAlumno, alumnoId, alumnoNombre })
    : { cantidad: 0, cargadas: [], pendientesEntrega: [] };
  return {
    eventos,
    horarios,
    fechas,
    notas: progreso.cantidad,
    notasCargadas: progreso.cargadas,
    pendientesEntrega: progreso.pendientesEntrega,
    parcialesDesdeCronograma: parcialesCron.insertadas,
    parcialesDesdeCronogramaItems: parcialesCron.insertadasItems
  };
}

async function filaPorNombre(db, cache, tabla, materiaId, nombre) {
  if (!materiaId || !nombre) return null;
  const clave = `${tabla}|${materiaId}`;
  if (!cache.has(clave)) {
    const sql = tabla === 'parciales'
      ? 'SELECT id, nombre, fecha FROM parciales WHERE materia_id = ?'
      : 'SELECT id, nombre FROM tareas WHERE materia_id = ?';
    cache.set(clave, (await db.execute({ sql, args: [materiaId] })).rows);
  }
  return cache.get(clave).find((fila) => coincidirNombreTarea(fila.nombre, nombre)) || null;
}

function mismaNota(anterior, nueva) {
  const a = Number(String(anterior ?? '').replace(',', '.'));
  const b = Number(String(nueva ?? '').replace(',', '.'));
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 0.001;
}

function notaNumerica(valor) {
  const n = Number(String(valor ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** El campus a veces muestra un intento viejo (5) y la devolución buena (8): no pisar con la menor. */
function debeAplicarNotaCampus(anterior, nueva) {
  if (mismaNota(anterior, nueva)) return false;
  const a = notaNumerica(anterior);
  const b = notaNumerica(nueva);
  if (a == null) return true;
  if (b == null) return false;
  return b >= a;
}

function textoNota(nota) {
  return formatearNotaParaMostrar(nota);
}

async function aplicarProgresoCampus({ db, progreso, alumnoId, alumnoNombre }) {
  if (!Array.isArray(progreso) || progreso.length === 0 || !alumnoId) {
    return { cantidad: 0, cargadas: [], pendientesEntrega: [] };
  }
  const cache = new Map();
  const escrituras = [];
  const cargadas = [];
  const pendientesEntrega = [];

  // Paso 1: Resolver todos los IDs (tareas/parciales) primero
  const itemsConId = [];
  for (const item of progreso) {
    let tabla = item?.tabla;
    let id = item?.id;
    const esNueva = !id || tabla === 'nueva' || String(id).startsWith('moodle_');
    if (esNueva) {
      const tarea = await filaPorNombre(db, cache, 'tareas', item.materiaId, item.nombre);
      const parcial = tarea ? null : await filaPorNombre(db, cache, 'parciales', item.materiaId, item.nombre);
      if (tarea) {
        tabla = 'tareas';
        id = tarea.id;
      } else if (parcial) {
        tabla = 'parciales';
        id = parcial.id;
        item.fecha = item.fecha || parcial.fecha;
      } else {
        continue;
      }
    }
    if (!id) continue;
    itemsConId.push({ ...item, tabla, id });
  }

  if (itemsConId.length === 0) return { cantidad: 0, cargadas, pendientesEntrega };

  // Paso 2: Batch fetch de completadas, notas_tareas, notas_parciales
  const tareaIds = [...new Set(itemsConId.filter((i) => i.tabla === 'tareas').map((i) => i.id))];
  const parcialIds = [...new Set(itemsConId.filter((i) => i.tabla === 'parciales').map((i) => i.id))];

  const [resCompletadas, resNotasTareas, resNotasParciales] = await Promise.all([
    tareaIds.length > 0
      ? db.execute({
          sql: `SELECT tarea_id FROM completadas WHERE tarea_id IN (${tareaIds.map(() => '?').join(',')}) AND (alumno_id = ? OR LOWER(alumno) = LOWER(?))`,
          args: [...tareaIds, alumnoId, alumnoNombre || '']
        })
      : { rows: [] },
    tareaIds.length > 0
      ? db.execute({
          sql: `SELECT id, tarea_id, nota, cerrada FROM notas_tareas WHERE tarea_id IN (${tareaIds.map(() => '?').join(',')}) AND (alumno_id = ? OR LOWER(alumno) = LOWER(?))`,
          args: [...tareaIds, alumnoId, alumnoNombre || '']
        })
      : { rows: [] },
    parcialIds.length > 0
      ? db.execute({
          sql: `SELECT id, parcial_id, nota, cerrada FROM notas_parciales WHERE parcial_id IN (${parcialIds.map(() => '?').join(',')}) AND (alumno_id = ? OR LOWER(alumno) = LOWER(?))`,
          args: [...parcialIds, alumnoId, alumnoNombre || '']
        })
      : { rows: [] }
  ]);

  const completadasSet = new Set(resCompletadas.rows.map((r) => r.tarea_id));
  const notasTareasMap = new Map(resNotasTareas.rows.map((r) => [r.tarea_id, r]));
  const notasParcialesMap = new Map(resNotasParciales.rows.map((r) => [r.parcial_id, r]));

  // Paso 3: Procesar en memoria
  for (const item of itemsConId) {
    const { tabla, id, nota, forzar, entregada, materiaNombre, nombre, fecha } = item;
    if (tabla === 'tareas') {
      const entregadaAca = completadasSet.has(id);
      if (nota != null && !entregadaAca && forzar && entregada) {
        escrituras.push({
          sql: `INSERT INTO completadas (tarea_id, alumno_id, alumno, completada_en) VALUES (?, ?, ?, datetime('now'))
                ON CONFLICT(tarea_id, alumno) DO UPDATE SET
                  alumno_id = excluded.alumno_id,
                  completada_en = CASE
                    WHEN completadas.completada_en IS NOT NULL AND TRIM(completadas.completada_en) != ''
                    THEN completadas.completada_en
                    ELSE excluded.completada_en
                  END`,
          args: [id, alumnoId, alumnoNombre || '']
        });
      }
      if (nota != null && !entregadaAca && !forzar) {
        pendientesEntrega.push({ materia: materiaNombre || '', nombre });
        continue;
      }
      if (nota != null && (entregadaAca || forzar)) {
        const notaGuardar = textoNota(nota);
        const previa = notasTareasMap.get(id);
        const notaPrevia = previa?.nota;
        if (forzar && !debeAplicarNotaCampus(notaPrevia, notaGuardar)) {
          if (mismaNota(notaPrevia, notaGuardar)) {
            cargadas.push({ tareaId: id, materia: materiaNombre || '', nombre, nota: notaGuardar, yaEstaba: true });
            if (previa && Number(previa.cerrada) !== 1) {
              escrituras.push({ sql: 'UPDATE notas_tareas SET cerrada = 1 WHERE id = ?', args: [previa.id] });
            }
          }
          continue;
        }
        cargadas.push({
          tareaId: id,
          materia: materiaNombre || '',
          nombre,
          nota: notaGuardar,
          yaEstaba: !!previa && mismaNota(notaPrevia, notaGuardar)
        });
        const guardaCerrada = forzar ? '' : 'WHERE notas_tareas.cerrada = 0';
        escrituras.push({
          sql: `INSERT INTO notas_tareas (id, tarea_id, alumno_id, alumno, nota, cargada_en, cerrada)
                VALUES (?, ?, ?, ?, ?, datetime('now'), 1)
                ON CONFLICT(tarea_id, alumno) DO UPDATE SET
                  alumno_id = excluded.alumno_id,
                  nota = excluded.nota,
                  cargada_en = excluded.cargada_en,
                  cerrada = 1
                ${guardaCerrada}`,
          args: [`nota_tarea_${id}_${alumnoId}`, id, alumnoId, alumnoNombre || '', notaGuardar]
        });
      }
    }
    if (tabla === 'parciales' && nota != null) {
      if (!parcialYaSeRindio(fecha)) continue;
      const existe = notasParcialesMap.get(id);
      if (Number(existe?.cerrada) === 1 && !forzar) continue;
      const previaNota = existe?.nota;
      cargadas.push({
        materia: materiaNombre || '',
        nombre,
        nota: textoNota(nota),
        yaEstaba: !!existe && mismaNota(previaNota, nota)
      });
      if (existe) {
        escrituras.push({
          sql: `UPDATE notas_parciales SET nota = ?, alumno_id = ?, alumno = ?, cerrada = 1 WHERE id = ?${forzar ? '' : ' AND cerrada = 0'}`,
          args: [nota, alumnoId, alumnoNombre || '', existe.id]
        });
      } else {
        escrituras.push({
          sql: 'INSERT INTO notas_parciales (id, parcial_id, alumno_id, alumno, nota, cerrada) VALUES (?, ?, ?, ?, ?, 1)',
          args: [`nota_${id}_${alumnoId}`, id, alumnoId, alumnoNombre || '', nota]
        });
      }
    }
  }
  if (escrituras.length === 0) return { cantidad: 0, cargadas, pendientesEntrega };
  await db.batch(escrituras, 'write');
  return { cantidad: escrituras.length, cargadas, pendientesEntrega };
}

async function insertarHorariosDetectados({ db, horarios }) {
  if (!Array.isArray(horarios) || horarios.length === 0) return 0;
  const validos = horarios.filter((h) => h?.materiaId && h.dia && h.horaInicio);
  if (!validos.length) return 0;

  // Batch fetch: traer TODOS los horarios existentes de una sola query
  const claves = validos.map((h) => `${h.materiaId}|${Number(h.dia)}|${h.horaInicio}`);
  const placeholders = claves.map(() => '(?, ?, ?)').join(', ');
  const args = validos.flatMap((h) => [h.materiaId, Number(h.dia), h.horaInicio]);
  const resExistentes = await db.execute({
    sql: `SELECT id, materia_id, dia, hora_inicio, hora_fin FROM horarios
          WHERE alumno_id IS NULL AND (materia_id, CAST(dia AS INTEGER), hora_inicio) IN (${placeholders})`,
    args
  });
  const existentes = new Map(resExistentes.rows.map((f) => [`${f.materia_id}|${f.dia}|${f.hora_inicio}`, f]));

  const inserts = [];
  const updates = [];
  let cambios = 0;

  for (const horario of validos) {
    const clave = `${horario.materiaId}|${Number(horario.dia)}|${horario.horaInicio}`;
    const existe = existentes.get(clave);
    if (existe) {
      if (String(existe.hora_fin || '') !== String(horario.horaFin || '')) {
        updates.push({
          sql: 'UPDATE horarios SET hora_fin = ? WHERE id = ?',
          args: [horario.horaFin || horario.horaInicio, existe.id]
        });
        cambios += 1;
      }
    } else {
      // Borrar horarios personales que choquen antes de insertar el global
      await db.execute({
        sql: `DELETE FROM horarios
              WHERE materia_id = ? AND CAST(dia AS INTEGER) = ? AND hora_inicio = ?
                AND alumno_id IS NOT NULL`,
        args: [horario.materiaId, Number(horario.dia), horario.horaInicio]
      });
      inserts.push({
        sql: 'INSERT INTO horarios (id, materia_id, dia, hora_inicio, hora_fin, aula, alumno_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        args: [`h_${randomUUID()}`, horario.materiaId, String(horario.dia), horario.horaInicio, horario.horaFin || horario.horaInicio, horario.aula || 'Virtual', null]
      });
    }
    // Borrar otros horarios globales del mismo día que no sean este
    await db.execute({
      sql: `DELETE FROM horarios
            WHERE materia_id = ? AND CAST(dia AS INTEGER) = ?
              AND hora_inicio != ? AND alumno_id IS NULL`,
      args: [horario.materiaId, Number(horario.dia), horario.horaInicio]
    });
  }

  if (updates.length > 0) await db.batch(updates, 'write');
  if (inserts.length > 0) await db.batch(inserts, 'write');
  return inserts.length + updates.length + cambios;
}

function celdaTexto(valor) {
  return valor == null ? '' : String(valor);
}

// Antes de escribir en la base, arma líneas legibles para el resumen de sync.
async function describirActualizacionFechas({ db, tareas, parciales, nombresPorId } = {}) {
  const mapaMaterias = nombresPorId instanceof Map ? nombresPorId : new Map();
  const lineas = [];
  const etiquetaCampo = (campo) => (campo === 'fin' ? 'entrega' : 'inicio');

  // Batch fetch tareas
  const tareasConCambio = (tareas || []).filter((f) => f?.id && (f.inicio || f.fin));
  if (tareasConCambio.length > 0) {
    const ids = tareasConCambio.map((f) => f.id);
    const placeholders = ids.map(() => '?').join(',');
    const res = await db.execute({
      sql: `SELECT id, nombre, materia_id, inicio, fin FROM tareas WHERE id IN (${placeholders})`,
      args: ids
    });
    const guardadas = new Map(res.rows.map((f) => [f.id, f]));
    for (const fila of tareasConCambio) {
      const guardada = guardadas.get(fila.id);
      if (!guardada) continue;
      const nombre = fila.nombre || celdaTexto(guardada.nombre);
      const materiaNombre = fila.materiaNombre || mapaMaterias.get(celdaTexto(guardada.materia_id)) || '';
      const partes = [];
      for (const campo of ['inicio', 'fin']) {
        if (!fila[campo]) continue;
        const antes = celdaTexto(guardada[campo]);
        partes.push(`${etiquetaCampo(campo)} ${formatearFechaTablero(antes)} → ${formatearFechaTablero(fila[campo])}`);
      }
      if (partes.length > 0) {
        lineas.push({ materiaNombre, texto: `«${nombre}»: ${partes.join('; ')}` });
      }
    }
  }

  // Batch fetch parciales
  const parcialesConCambio = (parciales || []).filter((f) => f?.id && f.fin);
  if (parcialesConCambio.length > 0) {
    const ids = parcialesConCambio.map((f) => f.id);
    const placeholders = ids.map(() => '?').join(',');
    const res = await db.execute({
      sql: `SELECT id, nombre, materia_id, fecha FROM parciales WHERE id IN (${placeholders})`,
      args: ids
    });
    const guardadas = new Map(res.rows.map((f) => [f.id, f]));
    for (const fila of parcialesConCambio) {
      const guardada = guardadas.get(fila.id);
      if (!guardada) continue;
      const nombre = fila.nombre || celdaTexto(guardada.nombre);
      const materiaNombre = fila.materiaNombre || mapaMaterias.get(celdaTexto(guardada.materia_id)) || '';
      const antes = celdaTexto(guardada.fecha);
      lineas.push({ materiaNombre, texto: `«${nombre}»: fecha ${formatearFechaTablero(antes)} → ${formatearFechaTablero(fila.fin)}` });
    }
  }

  return lineas;
}

async function actualizarFechasCampus({ db, tareas, parciales }) {
  const updates = [];
  for (const fila of tareas || []) {
    if (!fila?.id || (!fila.inicio && !fila.fin)) continue;
    updates.push({
      sql: `UPDATE tareas
            SET inicio = CASE WHEN ? != '' THEN ? ELSE inicio END,
                fin = CASE WHEN ? != '' THEN ? ELSE fin END
            WHERE id = ?`,
      args: [fila.inicio || '', fila.inicio || '', fila.fin || '', fila.fin || '', fila.id]
    });
  }
  for (const fila of parciales || []) {
    if (!fila?.id || !fila.fin) continue;
    updates.push({
      sql: 'UPDATE parciales SET fecha = ? WHERE id = ?',
      args: [fila.fin, fila.id]
    });
  }
  if (updates.length === 0) return 0;
  await db.batch(updates, 'write');
  return updates.length;
}

export async function actualizarUrlsParciales({ db, urlsParcialesActualizar }) {
  if (!Array.isArray(urlsParcialesActualizar) || urlsParcialesActualizar.length === 0) return 0;
  const updates = urlsParcialesActualizar
    .filter(({ id, url }) => id && url)
    .map(({ id, url }) => ({
      sql: 'UPDATE parciales SET url = ? WHERE id = ?',
      args: [url, id]
    }));
  if (updates.length === 0) return 0;
  await db.batch(updates, 'write');
  return updates.length;
}

