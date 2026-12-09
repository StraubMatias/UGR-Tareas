import { useState, useMemo } from 'react';
import { etiquetaMateria, type Materia } from '../core/cursada';
import type { RecursoMateriaTablero } from './portal/types';

// ── UTILIDAD: determinar tipo de recurso para mostrar ──────────────────
// Devuelve el nombre amigable que se mostrará en el encabezado de sección.
// 'clase' → "Clases grabadas"; cualquier otro tipo → "Material de estudio".
function tipoRecursoAviso(tipo: string): string {
  const t = (tipo || '').trim().toLowerCase();
  if (t === 'clase' || t.includes('clase') || t.includes('grabad')) return '🎥 Clases grabadas';
  return '📄 Material de estudio';
}

// ── COMPONENTE: tarjeta colapsable por materia ────────────────────────
// Por defecto solo muestra el título. Al hacer click/teclado, se despliega
// para ver las clases grabadas y el material de estudio de esa materia.
function TarjetaMateriaColapsable({
  nombreMateria,
  recursos,
}: {
  nombreMateria: string;
  recursos: RecursoMateriaTablero[];
}) {
  const [abierto, setAbierto] = useState(false);

  // Separar por tipo: 'clase' = clases grabadas; todo lo demás = material de estudio
  const clases = recursos.filter((r) => (r.tipo || '').trim().toLowerCase() === 'clase');
  const material = recursos.filter((r) => (r.tipo || '').trim().toLowerCase() !== 'clase');

  return (
    <div
      className="rounded-border border-slate-700 bg-[#0e1419] p-4 sm:p-6 mb-3 hover:bg-[#161d24]/30 transition-bg cursor-pointer"
      onClick={() => setAbierto((a) => !a)}
      role="button"
      tabIndex={0}
      aria-label="Mostrar detalles de la materia: " + nombreMateria
    >
      <div className="flex items-start justify-between">
        <h3
          className="text-sm font-semibold text-slate-100 truncate flex-1"
          title={nombreMateria}
        >
          {etiquetaMateria(nombreMateria)}
        </h3>
        <svg
          className="w-4 h-4 text-slate-500 transition-transform duration-150"
          viewBox="0 0 24 24"
          fill="currentColor"
          transform={`rotate(${abierto ? 180 : 0})`}
          aria-hidden="true"
        >
          <path d="M5.5 9.5l4 4L15.5 5.5" />
        </svg>
      </div>

      {abierto && (
        <div className="mt-2 pt-2 border-t border-slate-600/20">
          {/* Sección: Clases grabadas */}
          {clases.length > 0 && (
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between mb-1">
                <span className="text-slate-300">{tipoRecursoAviso('clase')}</span>
                <span className="text-slate-400 small">({clases.length})</span>
              </div>
              <ul className="space-y-0.5 max-w-xs">
                {clases.map((recurso) => {
                  const safeUrl = recurso.url && recurso.url.startsWith('http') ? recurso.url : '#';
                  const tituloLimpio = recurso.titulo?.replace(/<[^>]+>/g, '').trim() || 'Sin título';
                  return (
                    <li key={recurso.url || recurso.id} className="hover:text-slate-100 select-none">
                      <a
                        href={safeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-slate-100 underline cursor-pointer break-all"
                        title={recurso.titulo}
                      >
                        {tituloLimpio}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {/* Sección: Material de estudio */}
          {material.length > 0 && (
            <div className="space-y-2 text-xs mt-2">
              <div className="flex items-center justify-between mb-1">
                <span className="text-slate-300">{tipoRecursoAviso('material')}</span>
                <span className="text-slate-400 small">({material.length})</span>
              </div>
              <ul className="space-y-0.5 max-w-xs">
                {material.map((recurso) => {
                  const safeUrl = recurso.url && recurso.url.startsWith('http') ? recurso.url : '#';
                  const tituloLimpio = recurso.titulo?.replace(/<[^>]+>/g, '').trim() || 'Sin título';
                  return (
                    <li key={recurso.url || recurso.id} className="hover:text-slate-100 select-none">
                      <a
                        href={safeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-slate-100 underline cursor-pointer break-all"
                        title={recurso.titulo}
                      >
                        {tituloLimpio}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── COMPONENTE PRINCIPAL ──────────────────────────────────────────────
export default function VistaMaterial({ materias, recursosMateria }: {
  materias: Materia[];
  recursosMateria: RecursoMateriaTablero[];
}) {
  // Agrupar recursos por materia_id
  const porMateria = useMemo(() => {
    const mapa = new Map<string, RecursoMateriaTablero[]>();
    for (const recurso of recursosMateria) {
      const lista = mapa.get(recurso.materia_id) || [];
      lista.push(recurso);
      mapa.set(recurso.materia_id, lista);
    }
    return mapa;
  }, [recursosMateria]);

  // Filtrar solo las materias que tienen recursos asociados
  const materiasConRecursos = useMemo(
    () => materias.filter((materia) => (porMateria.get(materia.id) || []).length > 0),
    [materias, porMateria]
  );

  // Estados vacíos
  if (materias.length === 0) {
    return (
      <div className="rounded-border border-slate-700 bg-[#0e1419] p-6 sm:p-8">
        <h2 className="text-lg font-bold text-slate-100 mb-2">Material</h2>
        <p className="text-xs text-slate-400">
          No hay materias inscriptas para mostrar material.
        </p>
      </div>
    );
  }

  if (materiasConRecursos.length === 0) {
    return (
      <div className="rounded-border border-slate-700 bg-[#0e1419] p-6 sm:p-8">
        <h2 className="text-lg font-bold text-slate-100 mb-2">Material</h2>
        <p className="text-xs text-slate-400">
          No hay material sincronizado. Se trae del aula virtual cuando corre
          el sincronizar UGR.
        </p>
      </div>
    );
  }

  // Layout: grid de tarjetas colapsables, 2 columnas en desktop
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {materiasConRecursos.map((materia) => {
        const recursos = porMateria.get(materia.id) || [];
        return (
          <TarjetaMateriaColapsable
            nombreMateria={materia.nombre}
            recursos={recursos}
          />
        );
      })}
    </div>
  );
}