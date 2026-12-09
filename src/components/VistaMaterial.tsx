'use client';

import { useMemo } from 'react';

interface RecursoMateriaTablero {
  materia_id: string;
  titulo: string;
  url: string;
  tipo?: string;
}

interface VistaMaterialProps {
  materias: { id: string; nombre: string }[];
  recursosMateria: RecursoMateriaTablero[];
}

export default function VistaMaterial({ materias, recursosMateria }: VistaMaterialProps) {
  const porMateria = useMemo(() => {
    const mapa = new Map<string, RecursoMateriaTablero[]>();
    for (const recurso of recursosMateria) {
      const lista = mapa.get(recurso.materia_id) || [];
      lista.push(recurso);
      mapa.set(recurso.materia_id, lista);
    }
    return mapa;
  }, [recursosMateria]);

  const materiasConRecurso = useMemo(
    () => materias.filter((m) => (porMateria.get(m.id) || []).length > 0),
    [materias, porMateria]
  );

  if (materias.length === 0 || materiasConRecurso.length === 0) {
    return <div className="p-6 text-slate-400">No hay material para mostrar.</div>;
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {materiasConRecurso.map((materia) => {
        const recursos = porMateria.get(materia.id) || [];
        const claseRecursos = recursos.filter((r) => (r.tipo || '').trim().toLowerCase() === 'clase');
        const materialRecursos = recursos.filter((r) => (r.tipo || '').trim().toLowerCase() !== 'clase');
        return (
          <div
            key={materia.nombre}
            className="rounded-border border-slate-700 bg-[#0e1419] p-4 sm:p-6 mb-3 cursor-pointer"
            role="button"
            tabIndex={0}
          >
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              {materia.nombre}
            </h3>
            <div className="mt-2 text-xs text-slate-300">
              <span>{claseRecursos.length} clases</span>
              <span className="mx-2">|</span>
              <span>{materialRecursos.length} material</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}