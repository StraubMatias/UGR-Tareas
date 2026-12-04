import type { Materia, Nota, Parcial } from '../core/cursada';
import { pareceFinalExamen } from '../core/cursada';
import { calcularBadgeEstadoMateria } from './estado-materia-ui';
import type { InscripcionAlumno } from './companeros';

/**
 * Finales ocultos por alumno, con la misma fuente de verdad que la vista "Promoción":
 * si el estado calculado de una materia para un alumno es "Promociona" (ya cumplió las
 * condiciones de promoción), ese alumno no rinde su final y esos ítems no se le muestran.
 * Clave: alumno en minúsculas; valor: ids de tareas-finales a ocultar.
 */
export function calcularFinalesPromocionadosPorAlumno(
  alumnos: string[],
  materias: Materia[],
  parciales: Parcial[],
  notas: Nota[],
  inscripciones: InscripcionAlumno[]
): Record<string, string[]> {
  const nombres = new Set<string>([
    ...alumnos,
    ...inscripciones.map((fila) => fila.alumno)
  ]);
  const resultado: Record<string, string[]> = {};
  for (const alumno of nombres) {
    const ocultas = new Set<string>();
    for (const materia of materias) {
      if (calcularBadgeEstadoMateria(materia, alumno, parciales, notas, inscripciones)?.texto !== 'Promociona') continue;
      for (const tarea of materia.tareas || []) {
        if (pareceFinalExamen(tarea.nombre)) ocultas.add(tarea.id);
      }
    }
    if (ocultas.size > 0) resultado[alumno.toLowerCase()] = [...ocultas];
  }
  return resultado;
}

/**
 * Une los finales ocultos explícitos (tabla progreso_materias, enviados por el servidor)
 * con los calculados desde las condiciones de promoción: si alguna de las dos fuentes
 * dice que el alumno ya promocionó, el final no se le muestra.
 */
export function unirFinalesOcultos(
  explicitas: Record<string, string[]>,
  computadas: Record<string, string[]>
): Record<string, string[]> {
  const claves = new Set([...Object.keys(explicitas), ...Object.keys(computadas)]);
  const resultado: Record<string, string[]> = {};
  for (const clave of claves) {
    const ids = new Set([...(explicitas[clave] ?? []), ...(computadas[clave] ?? [])]);
    if (ids.size > 0) resultado[clave] = [...ids];
  }
  return resultado;
}
