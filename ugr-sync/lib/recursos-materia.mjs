// Clases grabadas y material de estudio de cada curso, desde la página
// /course/view.php de UGR Virtual. Solo se guardan módulos de lectura
// (resource/url/page/folder); el resto (assign, quiz, forum, zoom, …) ya lo
// cubre el sync principal como tareas/avisos/horarios. El link guardado es la
// view.php del módulo: se abre con la sesión UGR y muestra el
// archivo/video/enlace.
import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { UGR_BASE_URL, UGR_RUTAS } from './constantes.mjs';
import { conPool } from './sync/pool.mjs';

// Tipos de módulo de Moodle que cargan material (frente a los de «consigna»).
const MODULOS_MATERIAL = new Set(['resource', 'url', 'page', 'folder']);

// El tema agrega el rótulo de tipo al final del texto del ancla cuando no hay
// nombre de instancia («Archivo», «URL», «Página», «Carpeta»).
const ROTULO_POR_TIPO = {
  resource: /\s*archivo$/i,
  url: /\s*url$/i,
  page: /\s*p[aá]gina$/i,
  folder: /\s*carpeta$/i
};

function sinAcento(texto) {
  return String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** El título indica una grabación/clase (Clase 1, Encuentro…, Video…, Webinar…). */
export function tituloPareceClase(titulo) {
  const t = sinAcento(titulo);
  if (!t) return false;
  return /clase|catedra|charla|grabacion|encuentro|video|webinar|ponencia|presentacion/.test(t);
}

// Título del ancla: en el tema UGR el rótulo de tipo va en un span.accesshide
// anidado dentro de .instancename («Video de presentación <span class="accesshide"> URL</span>»):
// se clona y se saca el accesshide antes de leer el texto. Si falta el
// instancename, se usa el texto completo del ancla y se quita el rótulo pegado.
function tituloDeAncla($, ancla, tipoModulo) {
  const instancia = $(ancla).find('.instancename').first().clone();
  instancia.find('.accesshide').remove();
  const nombre = instancia.text().replace(/\s+/g, ' ').trim();
  if (nombre) return nombre;
  const crudo = $(ancla).text().replace(/\s+/g, ' ').trim();
  const rotulo = ROTULO_POR_TIPO[tipoModulo];
  const limpio = rotulo ? crudo.replace(rotulo, '').trim() : crudo;
  return limpio || crudo;
}

/**
 * Pura y testeable: extrae el material de un curso (clases + estudio) del HTML
 * de /course/view.php. Deduplica por «tipo#idMoodle» porque el bloque de
 * progreso de completion repite todos los items.
 */
export function extraerRecursosMateria(html, baseUrl = UGR_BASE_URL) {
  if (!html) return [];
  const $ = load(html);
  const vistos = new Set();
  const recursos = [];
  $('a.activityname[href*="/mod/"][href*="view.php"], a.aalink[href*="/mod/"][href*="view.php"]').each((_, ancla) => {
    const href = $(ancla).attr('href') || '';
    const tipoModulo = (href.match(/\/mod\/([a-z0-9_]+)/i) || [])[1];
    if (!tipoModulo || !MODULOS_MATERIAL.has(tipoModulo)) return;
    if ($(ancla).closest('nav, [role="navigation"], .footer').length) return;
    const idMoodle = (href.match(/[?&]id=(\d+)/) || [])[1];
    const clave = `${tipoModulo}#${idMoodle || href}`;
    if (vistos.has(clave)) return;
    vistos.add(clave);
    const titulo = tituloDeAncla($, ancla, tipoModulo);
    if (!titulo) return;
    let url;
    try {
      url = new URL(href, baseUrl).toString();
    } catch {
      url = href;
    }
    recursos.push({
      tipo: tituloPareceClase(titulo) ? 'clase' : 'material',
      titulo,
      url
    });
  });
  return recursos;
}

/** Crea la tabla en el primer sync (no requiere migración manual). */
export async function asegurarTablaRecursosMateria(db) {
  await db.execute({
    sql: `CREATE TABLE IF NOT EXISTS recursos_materia (
      id TEXT PRIMARY KEY,
      materia_id TEXT NOT NULL,
      tipo TEXT NOT NULL,
      titulo TEXT NOT NULL,
      url TEXT NOT NULL,
      actualizado_en TEXT NOT NULL
    )`
  });
}

function idRecurso(materiaId, tipo, url) {
  return createHash('sha1').update(`${materiaId}|${tipo}|${url}`).digest('hex').slice(0, 32);
}

/** Borra y reinserta el material de una materia en un solo batch. Solo se
 *  llama cuando la página del curso se leyó bien: un fallo de red no borra
 *  los datos ya sincronizados. */
export async function reemplazarRecursosMateria(db, materiaId, recursos) {
  await asegurarTablaRecursosMateria(db);
  const ahora = new Date().toISOString();
  const operaciones = [
    { sql: 'DELETE FROM recursos_materia WHERE materia_id = ?', args: [materiaId] }
  ];
  for (const recurso of recursos) {
    operaciones.push({
      sql: 'INSERT INTO recursos_materia (id, materia_id, tipo, titulo, url, actualizado_en) VALUES (?, ?, ?, ?, ?, ?)',
      args: [idRecurso(materiaId, recurso.tipo, recurso.url), materiaId, recurso.tipo, recurso.titulo, recurso.url, ahora]
    });
  }
  // Un solo batch (DELETE + INSERTs, o solo DELETE si el curso no tiene
  // material): queda o se actualiza todo de una vez.
  await db.batch(operaciones, 'write');
  return recursos.length;
}

/** Materias cuyo material se sincronizó hace menos de `ttlHoras`. Sirve para
 *  no releer las páginas de curso en syncs repetidos: la página es idéntica
 *  para todos los alumnos y el sync web corre por cada cuenta. */
async function materiasMaterialFrescas(db, ttlHoras) {
  let filas = [];
  try {
    const res = await db.execute({
      sql: 'SELECT materia_id, MAX(actualizado_en) AS ultimo FROM recursos_materia GROUP BY materia_id',
      args: []
    });
    filas = res.rows || [];
  } catch {
    return new Set(); // La tabla no existe todavía: nada está fresco.
  }
  const umbral = Date.now() - ttlHoras * 3_600_000;
  const frescas = new Set();
  for (const fila of filas) {
    const ultimo = Date.parse(String(fila.ultimo || ''));
    if (Number.isFinite(ultimo) && ultimo >= umbral) frescas.add(String(fila.materia_id));
  }
  return frescas;
}

async function pedirHtmlSeguro(cliente, ruta) {
  try {
    const pagina = await cliente.pedir(ruta);
    if (pagina?.html && !pagina.es_requiere_login) return pagina.html;
  } catch {
    // Sin sesión o error de red: se conserva el material ya sincronizado.
  }
  return '';
}

/**
 * Sincroniza clases + material de cada curso mapeado. Una sola lectura por
 * curso (el cache de optimizarLecturas la comparte con el resto del sync) y un
 * TTL por materia: si el material es reciente, no se vuelve a leer la página.
 * Devuelve { cursos, recursos, alDia, sinLectura }.
 */
export async function sincronizarRecursosMaterias({ db, cliente, mapeos, ttlHoras = 24 }) {
  const lista = (mapeos || []).filter((m) => m?.curso?.id && m?.coincidencia?.materia?.id);
  const frescas = await materiasMaterialFrescas(db, ttlHoras);
  const resumen = { cursos: 0, recursos: 0, alDia: 0, sinLectura: 0 };
  await conPool(lista, 4, async ({ curso, coincidencia }) => {
    const materiaId = String(coincidencia.materia.id);
    if (frescas.has(materiaId)) {
      resumen.alDia += 1;
      return;
    }
    const html = await pedirHtmlSeguro(cliente, UGR_RUTAS.curso(curso.id));
    if (!html) {
      resumen.sinLectura += 1;
      return;
    }
    const recursos = extraerRecursosMateria(html);
    await reemplazarRecursosMateria(db, materiaId, recursos);
    resumen.cursos += 1;
    resumen.recursos += recursos.length;
  });
  return resumen;
}
