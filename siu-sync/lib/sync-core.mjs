// SIU Guaraní 同步核心逻辑
import { load } from 'cheerio';
import { SIU_RUTAS } from './constantes.mjs';
import { crearClienteSIU } from './red.mjs';

export async function conectarSIU() {
  const usuario = process.env.SIU_USER;
  const contrasena = process.env.SIU_PASSWORD;
  if (!usuario || !contrasena) {
    throw new Error('Faltan SIU_USER y SIU_PASSWORD en el entorno');
  }
  return crearClienteSIU({ usuario, contrasena });
}

// --- 解析函数 ---

export function parsearHistoriaAcademica(html) {
  const materias = [];

  // If HTML is actually a JSON response from the AJAX endpoint, extract the cont field
  let parsedHtml = html;
  if (html.trim().startsWith('{')) {
    try {
      const json = JSON.parse(html);
      parsedHtml = json.cont || '';
    } catch {
      return materias;
    }
  }

  // Skip if empty or not HTML
  if (!parsedHtml || !parsedHtml.includes('<tr')) return materias;

  // Extract all rows from the table
  const rows = parsedHtml.match(/<tr[^>]*>([\s\S]*?)<\/tr>/gi) || [];

  for (const row of rows) {
    const cleanText = row.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    // Skip header rows and empty rows
    if (!cleanText || cleanText.length < 3) continue;
    if (/código|nombre|estado|nota|año|cuatrimestre|asignatura|materia/i.test(cleanText) && cleanText.length < 40) continue;
    if (/filtrar|buscar|todos|ninguno/i.test(cleanText) && cleanText.length < 30) continue;

    // Try to detect material codes (numeric like "1001" or alphanumeric like "INF-100", "MAT-200")
    const codigoMatch = cleanText.match(/\b((?:[A-Z]{2,4}[-.]?\d{3,4})|\d{3,5})\b/i);
    const codigo = codigoMatch ? codigoMatch[1].replace(/[-.]/, '') : null;

    // Detect status - check for SIU-specific status words (order matters: specific before generic)
    let estado = null;
    if (/PROMOCIONADO|PROMOCIONADA|PROMOCION\b/i.test(cleanText)) {
      estado = 'aprobada';
    } else if (/DESAPROBADO|DESAPROBADA/i.test(cleanText)) {
      estado = 'desaprobada';
    } else if (/APROBADO|APROBADA/i.test(cleanText)) {
      estado = 'aprobada';
    } else if (/REGULARIZADO|REGULARIZADA|REGULAR\b/i.test(cleanText)) {
      estado = 'regularizada';
    } else if (/CURSANDO|EN CURSO|EN_CURSO|ACTIVA|EN_CURSO/i.test(cleanText)) {
      estado = 'cursando';
    } else if (/INSCRIBIDO|INSCRIBIDA|INSCRITA|INSCRIPTO|INSCRIPTA/i.test(cleanText)) {
      estado = 'inscripta';
    } else if (/LIBRE|AUSENTE/i.test(cleanText)) {
      estado = 'libre';
    }

    // Extract from individual table cells for better accuracy
    const tdMatches = row.match(/<td[^>]*>([\s\S]*?)<\/td>/gi) || [];
    let nombre = null;
    let nota = null;

    if (tdMatches.length >= 2) {
      // First TD often has code, second has name
      const firstTd = tdMatches[0]?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const secondTd = tdMatches[1]?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

      // Try to find the name (longer text, not a code)
      for (const td of tdMatches) {
        const tdText = td.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (tdText.length > 3 && tdText.length < 100) {
          // Skip if it looks like a code or number
          if (!/^\d+$/.test(tdText) && !/^[A-Z]{2,4}[-.]?\d{3,4}$/.test(tdText.toUpperCase()) && !/^\d{3,5}$/.test(tdText)) {
            nombre = tdText;
            break;
          }
        }
      }

      // Try to find a grade (number between 1 and 10)
      for (const td of tdMatches) {
        const tdText = td.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        const notaMatch = tdText.match(/\b(10|9\.?\d?|8\.?\d?|7\.?\d?|6\.?\d?|5\.?\d?|4\.?\d?|3\.?\d?|2\.?\d?|1\.?\d?|0\.?\d?)\b/);
        if (notaMatch) {
          nota = parseFloat(notaMatch[1]);
          break;
        }
      }
    }

    // Also try to find name and grade from the full row text
    if (!nombre) {
      const betweenMatch = cleanText.match(/((?:[A-Z]{2,4}[-.]?\d{3,4})|\d{3,5})\s+(.+?)\s+(?:PROMOCIONADO|PROMOCIONADA|PROMOCION|DESAPROBADO|DESAPROBADA|APROBADO|APROBADA|REGULARIZADO|REGULARIZADA|REGULAR|CURSANDO|DESAPROBADO|DESAPROBADA|INSCRIBIDO|INSCRITA|LIBRE|AUSENTE)/i);
      if (betweenMatch) {
        nombre = betweenMatch[2].trim();
      }
    }

    if (!nota) {
      const notaMatch = cleanText.match(/\b(10|9\.?\d?|8\.?\d?|7\.?\d?|6\.?\d?|5\.?\d?|4\.?\d?|3\.?\d?|2\.?\d?|1\.?\d?|0\.?\d?)\s*(?:\/\s*10)?\b/);
      if (notaMatch) {
        nota = parseFloat(notaMatch[1]);
      }
    }

    // Only include if we found meaningful data
    if (codigo || estado || nota !== null) {
      materias.push({
        codigoMateria: codigo || `materia_${materias.length + 1}`,
        nombreMateria: nombre || cleanText.substring(0, 100),
        estado: estado || 'cursando',
        nota: nota
      });
    }
  }

  // Remove duplicates by code
  const seen = new Set();
  return materias.filter(m => {
    if (seen.has(m.codigoMateria)) return false;
    seen.add(m.codigoMateria);
    return true;
  });
}

export function codigoPlanDesdeActividadSiu(textoActividad) {
  const match = String(textoActividad || '').match(/V\.TUCS\.(\d+)\.(\d+)\.(\d+)/i);
  if (!match) return null;
  return `${match[1]}.${parseInt(match[2], 10)}.${match[3]}`;
}

export function interpretarNotaPlanSiu(notaTexto, origenTexto) {
  const notaLimpia = String(notaTexto || '').trim();
  const origen = String(origenTexto || '').trim();
  const combinado = `${origen} ${notaLimpia}`;
  const match = notaLimpia.match(/(\d+(?:[.,]\d+)?)/);
  const notaBruta = match ? parseFloat(match[1].replace(',', '.')) : null;
  const notaValida = notaBruta != null && !Number.isNaN(notaBruta) && notaBruta >= 1 && notaBruta <= 10;

  // «Regularidad» no aprueba la materia: solo indica que está cursada / regularizada.
  if (/regularidad|regularizado|regularizada|\bregular\b/i.test(combinado)) {
    return { omitir: false, estado: 'cursando', nota: notaValida ? notaBruta : null };
  }

  if (!notaLimpia && /en\s*curso/i.test(origen)) {
    return { omitir: true, estado: 'cursando' };
  }

  if (!notaValida || notaBruta < 4) {
    return { omitir: true, estado: 'pendiente' };
  }

  let estado = 'aprobada';
  if (/promocion/i.test(combinado)) estado = 'promocionada';
  return { omitir: false, estado, nota: notaBruta };
}

export function extraerHtmlPlanEstudio(respuesta) {
  let texto = typeof respuesta === 'string' ? respuesta : String(respuesta || '');
  if (texto.trim().startsWith('{')) {
    try {
      const json = JSON.parse(texto);
      texto = typeof json.cont === 'string' ? json.cont : texto;
    } catch {
      // seguir con el texto original
    }
  }
  if (typeof texto !== 'string' || texto.length === 0) return '';
  const scriptMatch = texto.match(/kernel\.renderer\.on_arrival\((\{[\s\S]*\})\);\s*<\/script>/);
  if (scriptMatch) {
    try {
      const payload = JSON.parse(scriptMatch[1]);
      if (payload.content) return payload.content;
    } catch {
      // seguir con el texto original
    }
  }
  return texto;
}

export function parsearPlanEstudio(html) {
  const tabla = extraerHtmlPlanEstudio(html);
  const $ = load(tabla);
  const materias = [];

  $('tr.materia').each((_, fila) => {
    const celdas = $(fila).find('td').toArray().map((celda) => $(celda).text().replace(/\s+/g, ' ').trim());
    if (celdas.length < 5) return;
    const actividad = celdas[0] || '';
    const codigoMateria = codigoPlanDesdeActividadSiu(actividad);
    const nombreMateria = actividad.replace(/\s*\(V\.TUCS\.[^)]+\)\s*$/i, '').trim() || actividad;
    const interpretacion = interpretarNotaPlanSiu(celdas[4], celdas[5]);
    materias.push({
      codigoMateria,
      codigoSiu: actividad.match(/V\.TUCS\.[\d.]+/i)?.[0] || null,
      nombreMateria,
      estado: interpretacion.estado || 'pendiente',
      nota: interpretacion.nota ?? null,
      omitir: interpretacion.omitir,
      enCurso: interpretacion.estado === 'cursando'
    });
  });

  return materias;
}

export function clasificarImportacionPlanSiu(materiasPlan, progresoExistente = new Map()) {
  const cargadas = [];
  const yaTenias = [];
  const enCurso = materiasPlan.filter((materia) => materia.enCurso).length;

  for (const materia of materiasPlan) {
    if (materia.omitir || !materia.codigoMateria) continue;
    if (materia.estado !== 'cursando' && materia.nota == null) continue;

    const existente = progresoExistente.get(materia.codigoMateria);
    const notaTexto = materia.nota == null ? null : String(materia.nota).replace(',', '.');
    const existenteNota = existente?.nota == null ? null : String(existente.nota).replace(',', '.');
    const item = {
      codigo: materia.codigoMateria,
      nombre: materia.nombreMateria,
      nota: notaTexto,
      estado: materia.estado
    };
    const igual = existente && existente.estado === materia.estado && existenteNota === notaTexto;
    if (igual) {
      yaTenias.push(item);
      continue;
    }
    cargadas.push(item);
  }

  return { cargadas, yaTenias, enCurso };
}

// --- Sincronización principal ---
// Plan de estudio: parsearPlanEstudio / parsearHistoriaAcademica.
// Inscripciones a exámenes en SIU: no implementado (inscripcionesExamenes queda []).

export async function sincronizarSIU({ cliente } = {}) {
  if (!cliente) {
    cliente = await conectarSIU();
  }

  const resultados = {
    planEstudio: [],
    materiasAprobadas: [],
    enCurso: 0,
    inscripcionesExamenes: [],
    error: null,
  };

  try {
    await cliente.autenticar();

    const resPlan = await cliente.pedir(`${SIU_RUTAS.planEstudio}?checks=t`);
    if (resPlan.html.includes('"cod":"-2"')) {
      throw new Error('La sesión de SIU Guaraní expiró. Volvé a intentar.');
    }

    resultados.planEstudio = parsearPlanEstudio(resPlan.html);
    resultados.materiasAprobadas = resultados.planEstudio.filter(
      (materia) => !materia.omitir && materia.codigoMateria && materia.nota != null && ['aprobada', 'promocionada'].includes(materia.estado)
    );
    resultados.enCurso = resultados.planEstudio.filter((materia) => materia.enCurso).length;
  } catch (error) {
    resultados.error = error.message;
    console.error('❌ Error sincronizando SIU:', error.message);
  }

  return resultados;
}

