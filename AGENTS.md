# UGR-Tareas — Reglas para el asistente

## Contexto del proyecto
Repositorio de trabajos, prácticas y scripts de la Tecnicatura Universitaria en Ciberseguridad (UGR).
Priorizá claridad, legibilidad, seguridad y cambios acotados.

## Reglas de trabajo
- Respondé en español rioplatense claro y directo.
- Hacé cambios mínimos y focalizados en lo pedido; no reescribas código que no hace falta tocar.
- No dejes placeholders (`TODO`, `pass` vacío, código a medias) en la solución final.
- No hardcodees contraseñas, API keys, tokens ni rutas locales absolutas innecesarias.
- Validá entradas y manejá errores de forma explícita.
- Jamás commitees ni hagas push: dejá los cambios verificados y pasale al
  usuario el mensaje sugerido; el que commitea es siempre el usuario.
- Identidad git: commitear SIEMPRE con la identidad configurada
  (user.name `Matias Straub`, user.email `straubmatias14@gmail.com`); nunca
  usar `--author`, `-c user.name=...` ni ninguna otra autoría, para que
  todos los commits (del usuario y de herramientas/agentes) aparezcan
  unificados en la cuenta de GitHub.
- No hay límite de tiempo ni de tokens: el usuario rota entre varios
  proveedores/modelos, así que no tengas prisa. Trabajá a fondo, verificá
  bien cada paso y preferí la solución correcta y meditada antes que la
  rápida; el costo de continuar con otro modelo es nulo para el usuario.

## Estilo y entrega
- Antes de editar o proponer cambios grandes, resumí en 2-4 líneas el enfoque.
- Si agregás dependencias o comandos, indicá cómo probarlos de forma reproducible.

## Recurso del repo
- `.agents/skills/ugr-tareas/SKILL.md` — manual de operaciones del proyecto:
  comandos exactos (typecheck, tests, sync UGR/SIU), trampas del entorno
  (PowerShell, libsql local, identifiers) y mapa de la lógica de negocio.
  Cargarlo cuando se trabaje en este repo o se corran sus comandos.
- Si existe `APRENDIZAJES.md` en la raíz (local, no va a git): leerlo al
  empezar. Contiene lecciones acumuladas del agente sobre este proyecto.
