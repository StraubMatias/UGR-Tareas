/**
 * Ejecuta `fn` sobre `items` con hasta `concurrency` llamadas HTTP en paralelo.
 * Mantiene el orden de los resultados. Usado en overviews, foros y calendarios.
 */
export async function conPool(items, concurrency = 8, fn) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const resultados = new Array(items.length);
  let indice = 0;
  async function trabajador() {
    while (indice < items.length) {
      const actual = indice++;
      if (actual >= items.length) break;
      try {
        resultados[actual] = await fn(items[actual], actual);
      } catch (e) {
        console.error(`Error en worker procesando item ${actual}:`, e);
        resultados[actual] = null;
      }
    }
  }
  const hilos = Math.max(1, Math.min(Number(concurrency) || 8, items.length || 1));
  await Promise.all(Array.from({ length: hilos }, () => trabajador()));
  return resultados;
}
