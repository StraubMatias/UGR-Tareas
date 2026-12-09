import { useMemo } from 'react';
import { etiquetaMateria, type Materia } from '../core/cursada';
import type { RecursoMateriaTablero } from './portal/types';

interface Props {
  materias: Materia[];
  recursosMateria: RecursoMateriaTablero[];
}

// Vista "Material": clases grabadas y material de estudio de cada materia que
// el alumno cursa, sincronizados desde el aula virtual UGR. No hay nada
// manual: todo llega con el sincronizar UGR (tabla recursos_materia).
export default function VistaMaterial({ materias, recursosMateria }: Props) {
  const porMateria = useMemo(() => {
    const mapa = new Map<string, RecursoMateriaTablero[]>();
    for (const recurso of recursosMateria) {
      const lista = mapa.get(recurso.materia_id) || [];
      lista.push(recurso);
      mapa.set(recurso.materia_id, lista);
    }
    return mapa;
  }, [recursosMateria]);

  const materiasConRecursos = useMemo(
    () => materias.filter((materia) => (porMateria.get(materia.id) || []).length > 0),
    [materias, porMateria]
  );

  if (materias.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-[#121821] p-6 sm:p-8">
        <h2 className="text-lg font-bold text-white mb-1">Material</h2>
        <p className="text-sm text-slate-400">Todavía no tienes materias inscriptas para mostrar material.</p>
      </div>
    );
  }

  if (materiasConRecursos.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-[#121821] p-6 sm:p-8">
        <h2 className="text-lg font-bold text-white mb-1">Material</h2>
        <p className="text-sm text-slate-400">
          Aún no hay material sincronizado. Se trae solo del aula virtual cuando corre el sincronizar UGR.
        </p>
      </div>
    );
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {materiasConRecursos.map((materia) => {
        const recursos = porMateria.get(materia.id) || [];
        const clases = recursos.filter((recurso) => recurso.tipo === 'clase');
        const estudio = recursos.filter((recurso) => recurso.tipo !== 'clase');
        return (
          <section key={materia.id} className="rounded-2xl border border-slate-800 bg-[#121821] p-5 sm:p-6 space-y-4">
            <h3 className="text-base font-bold text-white">{etiquetaMateria(materia.nombre)}</h3>
            {clases.length > 0 && (
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-cyan-300 mb-2">🎥 Clases grabadas</h4>
                <ul className="space-y-1.5">
                  {clases.map((recurso) => (
                    <li key={recurso.url} className="text-sm">
                      <a
                        href={recurso.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-cyan-200 hover:text-cyan-100 hover:underline break-all"
                      >
                        {recurso.titulo} ↗
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {estudio.length > 0 && (
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300 mb-2">📄 Material de estudio</h4>
                <ul className="space-y-1.5">
                  {estudio.map((recurso) => (
                    <li key={recurso.url} className="text-sm">
                      <a
                        href={recurso.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-amber-200 hover:text-amber-100 hover:underline break-all"
                      >
                        {recurso.titulo} ↗
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
