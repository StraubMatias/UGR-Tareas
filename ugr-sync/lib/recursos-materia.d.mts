export interface RecursoMateria {
  /** 'clase' (grabación/clase) o 'material' (PDF, guía, link, carpeta). */
  tipo: string;
  titulo: string;
  url: string;
}

export interface ResumenRecursosMateria {
  cursos: number;
  recursos: number;
  alDia: number;
  sinLectura: number;
}

export function tituloPareceClase(titulo: string): boolean;
export function extraerRecursosMateria(html: string, baseUrl?: string): RecursoMateria[];
export function asegurarTablaRecursosMateria(db: unknown): Promise<void>;
export function reemplazarRecursosMateria(db: unknown, materiaId: string, recursos: RecursoMateria[]): Promise<number>;
export function sincronizarRecursosMaterias(opciones: {
  db: unknown;
  cliente: unknown;
  mapeos?: unknown[];
  ttlHoras?: number;
}): Promise<ResumenRecursosMateria>;
