// Tests del módulo de clases + material (recursos-materia.mjs):
// extractor del HTML de /course/view.php, clasificación clase/material,
// persistencia por materia y la lógica de TTL de sincronizarRecursosMaterias.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extraerRecursosMateria,
  tituloPareceClase,
  reemplazarRecursosMateria,
  sincronizarRecursosMaterias
} from '../lib/recursos-materia.mjs';
import { UGR_RUTAS } from '../lib/constantes.mjs';

// Emula la página /course/view.php de UGR Virtual: secciones con anclas de
// módulos. El tema Adaptable mete el rótulo de tipo (Archivo/URL/Página) en un
// span.accesshide anidado dentro de .instancename. El bloque de progreso de
// completion (2ª sección) repite el resource#101: la dedup debe dejar uno solo.
const FIXTURE_CURSO = `
<html><body>
<div class="section" data-section="0">
  <a class="aalink activityname" href="/mod/resource/view.php?id=101" title="Clase 1"><span class="instancename">Clase 1 <span class="accesshide"> Archivo</span></span></a>
  <a class="aalink activityname" href="/mod/resource/view.php?id=102"><span class="instancename">Programa de la materia <span class="accesshide"> Archivo</span></span></a>
  <a class="aalink activityname" href="/mod/url/view.php?id=103"><span class="instancename">Video de presentación <span class="accesshide"> URL</span></span></a>
  <a class="aalink activityname" href="/mod/zoom/view.php?id=104"><span class="instancename">Clases sincrónicas <span class="accesshide"> Zoom</span></span></a>
  <a class="aalink activityname" href="/mod/assign/view.php?id=105"><span class="instancename">Trabajo Práctico 1 <span class="accesshide"> Tarea</span></span></a>
  <a class="aalink activityname" href="/mod/page/view.php?id=106"><span class="instancename">Tutorial de acceso a colección IRAM <span class="accesshide"> Página</span></span></a>
  <a class="aalink activityname" href="/mod/url/view.php?id=107">Informe Ciberseguridad 2016. B.I.D. URL</a>
</div>
<div class="section" data-section="1">
  <a class="aalink activityname" href="/mod/resource/view.php?id=101" title="Clase 1"><span class="instancename">Clase 1 <span class="accesshide"> Archivo</span></span></a>
  <a class="aalink activityname" href="/mod/folder/view.php?id=108"><span class="instancename">Banco de ejercicios <span class="accesshide"> Carpeta</span></span></a>
</div>
</body></html>`;

test('extraerRecursosMateria: solo resource/url/page/folder, dedup y rótulos', () => {
  const recursos = extraerRecursosMateria(FIXTURE_CURSO);
  const ids = recursos.map((r) => r.url.match(/id=(\d+)/)?.[1]).filter(Boolean);
  assert.deepEqual(ids, ['101', '102', '103', '106', '107', '108']);
  assert.equal(recursos.length, 6);
  const tiposPorId = Object.fromEntries(recursos.map((r) => [r.url.match(/id=(\d+)/)[1], r.tipo]));
  assert.equal(tiposPorId['101'], 'clase');
  assert.equal(tiposPorId['102'], 'material');
  assert.equal(tiposPorId['103'], 'clase');
  assert.equal(tiposPorId['106'], 'material');
  assert.equal(tiposPorId['107'], 'material');
  assert.equal(tiposPorId['108'], 'material');
  // El repetido del bloque de progreso queda una sola vez.
  assert.equal(recursos.filter((r) => r.url.includes('id=101')).length, 1);
  // El rótulo del tipo (span.accesshide) no se mete en el título.
  const titulosPorId = Object.fromEntries(recursos.map((r) => [r.url.match(/id=(\d+)/)[1], r.titulo]));
  assert.equal(titulosPorId['101'], 'Clase 1');
  assert.equal(titulosPorId['102'], 'Programa de la materia');
  assert.equal(titulosPorId['103'], 'Video de presentación');
  // El ancla sin instancename (fallback a texto plano) pierde el rótulo «URL».
  assert.equal(titulosPorId['107'], 'Informe Ciberseguridad 2016. B.I.D.');
  // Las URLs son absolutas sobre UGR Virtual.
  for (const recurso of recursos) {
    assert.match(recurso.url, /^https:\/\/virtual\.ugr\.edu\.ar\/mod\//);
  }
});

test('extraerRecursosMateria: entrada vacía o null devuelve []', () => {
  assert.deepEqual(extraerRecursosMateria(''), []);
  assert.deepEqual(extraerRecursosMateria(null), []);
});

test('tituloPareceClase: casos reales del aula', () => {
  assert.equal(tituloPareceClase('Evaluación y Gestión de Riesgos - Clase 1'), true);
  assert.equal(tituloPareceClase('Encuentro Auditorías, 31 de marzo de 2026'), true);
  assert.equal(tituloPareceClase('Webinar «Gestión del riesgo de TI»'), true);
  assert.equal(tituloPareceClase('Video de presentación'), true);
  assert.equal(tituloPareceClase('Material U1, Auditorías de SI.'), false);
  assert.equal(tituloPareceClase('Gestión del riesgo de las TI NTC 27005'), false);
  assert.equal(tituloPareceClase(''), false);
});

function crearDbFake({ frescas = [], tablaExiste = true } = {}) {
  const log = [];
  let batchLlamada = null;
  const db = {
    async execute(instruccion) {
      const sql = typeof instruccion === 'string' ? instruccion : instruccion.sql;
      if (/^CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/^SELECT materia_id, MAX/i.test(sql)) {
        if (!tablaExiste) throw new Error('no such table: recursos_materia');
        return { rows: frescas };
      }
      log.push(sql);
      return { rows: [] };
    },
    async batch(operaciones, modo) {
      batchLlamada = { operaciones, modo };
      return [];
    }
  };
  return { db, log, obtenerBatch: () => batchLlamada };
}

function crearClienteFake(htmlPorRuta = {}) {
  const peticiones = [];
  return {
    peticiones,
    async pedir(ruta) {
      peticiones.push(ruta);
      const html = htmlPorRuta[ruta];
      if (html) return { html, es_requiere_login: false };
      return { html: '', es_requiere_login: true };
    }
  };
}

test('reemplazarRecursosMateria: DELETE + INSERT en un solo batch', async () => {
  const { db, obtenerBatch } = crearDbFake();
  const cantidad = await reemplazarRecursosMateria(db, 'm9', [{
    tipo: 'clase',
    titulo: 'Clase 1',
    url: 'https://virtual.ugr.edu.ar/mod/resource/view.php?id=101'
  }]);
  assert.equal(cantidad, 1);
  const batch = obtenerBatch();
  assert.equal(batch.modo, 'write');
  assert.equal(batch.operaciones.length, 2);
  assert.match(batch.operaciones[0].sql, /DELETE FROM recursos_materia WHERE materia_id = \?/);
  assert.deepEqual(batch.operaciones[0].args, ['m9']);
  assert.match(batch.operaciones[1].sql, /INSERT INTO recursos_materia/);
  assert.equal(batch.operaciones[1].args[1], 'm9');
});

test('reemplazarRecursosMateria: sin recursos igual limpia los anteriores', async () => {
  const { db, obtenerBatch } = crearDbFake();
  const cantidad = await reemplazarRecursosMateria(db, 'm9', []);
  assert.equal(cantidad, 0);
  const batch = obtenerBatch();
  assert.equal(batch.operaciones.length, 1);
  assert.match(batch.operaciones[0].sql, /DELETE/);
});

test('sincronizarRecursosMaterias: TTL fresco no vuelve a leer el curso', async () => {
  const { db } = crearDbFake({ frescas: [{ materia_id: 'm1', ultimo: new Date().toISOString() }] });
  const cliente = crearClienteFake();
  const resumen = await sincronizarRecursosMaterias({
    db,
    cliente,
    mapeos: [{ curso: { id: 'c1' }, coincidencia: { materia: { id: 'm1' } } }]
  });
  assert.deepEqual(resumen, { cursos: 0, recursos: 0, alDia: 1, sinLectura: 0 });
  assert.equal(cliente.peticiones.length, 0);
});

test('sincronizarRecursosMaterias: material vencido sí relee y reescribe', async () => {
  const { db, obtenerBatch } = crearDbFake({
    frescas: [{ materia_id: 'm1', ultimo: '2020-01-01T00:00:00.000Z' }]
  });
  const ruta = UGR_RUTAS.curso('c1');
  const cliente = crearClienteFake({ [ruta]: FIXTURE_CURSO });
  const resumen = await sincronizarRecursosMaterias({
    db,
    cliente,
    mapeos: [{ curso: { id: 'c1' }, coincidencia: { materia: { id: 'm1' } } }]
  });
  assert.deepEqual(resumen, { cursos: 1, recursos: 6, alDia: 0, sinLectura: 0 });
  assert.deepEqual(cliente.peticiones, [ruta]);
  assert.equal(obtenerBatch().operaciones.length, 7); // 1 DELETE + 6 INSERTs
});

test('sincronizarRecursosMaterias: fallo de lectura conserva lo anterior', async () => {
  const { db, obtenerBatch } = crearDbFake({
    frescas: [{ materia_id: 'm1', ultimo: '2020-01-01T00:00:00.000Z' }]
  });
  const cliente = crearClienteFake(); // todo responde «requiere login»
  const resumen = await sincronizarRecursosMaterias({
    db,
    cliente,
    mapeos: [{ curso: { id: 'c1' }, coincidencia: { materia: { id: 'm1' } } }]
  });
  assert.equal(resumen.sinLectura, 1);
  assert.equal(resumen.cursos, 0);
  assert.equal(obtenerBatch(), null); // no se tocó la tabla
});

test('sincronizarRecursosMaterias: tabla inexistente no rompe (todo se relee)', async () => {
  const { db, obtenerBatch } = crearDbFake({ tablaExiste: false });
  const ruta = UGR_RUTAS.curso('c1');
  const cliente = crearClienteFake({ [ruta]: FIXTURE_CURSO });
  const resumen = await sincronizarRecursosMaterias({
    db,
    cliente,
    mapeos: [{ curso: { id: 'c1' }, coincidencia: { materia: { id: 'm1' } } }]
  });
  assert.equal(resumen.cursos, 1);
  assert.equal(resumen.recursos, 6);
  assert.equal(obtenerBatch().operaciones.length, 7);
});
