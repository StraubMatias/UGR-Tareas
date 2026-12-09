import { useCallback, useEffect, useMemo } from 'react';
import { materiasQueCursa } from '../lib/companeros';
import { armarDerivadosTablero, diasDesdeCreacionPortal, resolverMateriaRankingVisible } from '../lib/tablero-cursada';
import { useNovedadesConocidas } from './useNovedadesConocidas';
import { useTableroCarga } from './useTableroCarga';
import { usePlanEstudioDerivados } from './usePlanEstudioDerivados';
import { usePortalAcceso } from './usePortalAcceso';
import { useTableroAcciones } from './useTableroAcciones';
import { marcarNotificacionesVistasEnStorage, useNotificacionesPortal } from './useNotificacionesPortal';
import { useTableroEstadoDatos } from './useTableroEstadoDatos';
import { useTableroEstadoUi } from './useTableroEstadoUi';
import { useTableroEstadoAcceso } from './useTableroEstadoAcceso';
import { useTableroAdminForms } from './useTableroAdminForms';
import type { PortalPestana } from '../components/portal/types';
import { responderInvitacionGrupoAction } from '../app/actions';

export function useTableroPortal() {
  const datos = useTableroEstadoDatos();
  const ui = useTableroEstadoUi();
  const acceso = useTableroEstadoAcceso();
  const admin = useTableroAdminForms();

  const {
    tareaFoco,
    tareaFocoVisible,
    setTareaFocoVisible,
    setPestana,
    setTareaFoco,
    notificacionesVistas,
    setNotificacionesVistas
  } = ui;
  const {
    usuarioActual,
    setUserPassChange,
    setNuevoUserChange,
    setModalPasswordOpen,
    setMsgPassChange
  } = acceso;

  const esAdmin = acceso.rolUsuario === 'admin';
  const plan = usePlanEstudioDerivados(
    datos.progresoPlan,
    acceso.usuarioActual,
    ui.materiasSimuladas,
    ui.cuatrimestreSimulado
  );

  useEffect(() => {
    document.title = 'UGR - Tareas';
  }, []);

  useNotificacionesPortal(
    acceso.usuarioActual,
    ui.notificacionesAbiertas,
    ui.notificacionesRef,
    ui.setNotificacionesVistas,
    (v) => ui.setNotificacionesAbiertas(v)
  );

  useEffect(() => {
    if (!tareaFoco || !tareaFocoVisible) return undefined;

    const temporizadorScroll = setTimeout(() => {
      const elemento = document.getElementById(`tarea-${tareaFoco.tareaId}`);
      if (elemento) {
        elemento.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 150);

    const apagarFoco = setTimeout(() => {
      setTareaFocoVisible(false);
    }, 2500);

    return () => {
      clearTimeout(temporizadorScroll);
      clearTimeout(apagarFoco);
    };
  }, [tareaFoco, tareaFocoVisible, setTareaFocoVisible]);

  useNovedadesConocidas(
    acceso.usuarioActual,
    ui.cargando,
    datos.materias,
    datos.parciales,
    datos.inscripciones,
    ui.setNovedades
  );

  const idsMisMateriasCursadas = useMemo(
    () => materiasQueCursa(datos.inscripciones, acceso.usuarioActual ?? ''),
    [datos.inscripciones, acceso.usuarioActual]
  );
  const materiasMisCursadas = useMemo(
    () => datos.materias.filter((materia) => idsMisMateriasCursadas.has(materia.id)),
    [datos.materias, idsMisMateriasCursadas]
  );
  const materiaRankingVisible = useMemo(
    () => resolverMateriaRankingVisible(ui.materiaRanking, materiasMisCursadas),
    [ui.materiaRanking, materiasMisCursadas]
  );
  // % de carrera: materias aprobadas/promocionadas (plan SIU Guaraní) sobre
  // las 26 del plan de estudio. null hasta que hay sesión y progreso.
  const porcentajeCarrera = useMemo(() => {
    if (!acceso.usuarioActual || datos.progresoPlan.length === 0) return null;
    const total = plan.planDeEstudio.length;
    if (total === 0) return null;
    return Math.round((plan.materiasAprobadasUsuario.length / total) * 100);
  }, [acceso.usuarioActual, datos.progresoPlan, plan]);

  const { cargarBD } = useTableroCarga({
    periodoSeleccionado: datos.periodoSeleccionado,
    setPeriodoSeleccionado: datos.setPeriodoSeleccionado,
    periodoEspejoRef: ui.periodoEspejoRef,
    usuarioActual: acceso.usuarioActual,
    setCargando: ui.setCargando,
    setUsuarioActual: acceso.setUsuarioActual,
    pausarRefrescoRef: ui.pausarRefrescoRef,
    refrescandoRef: ui.refrescandoRef,
    setRolUsuario: acceso.setRolUsuario,
    setOrigenCuenta: acceso.setOrigenCuenta,
    setUgrUsuarioCuenta: acceso.setUgrUsuarioCuenta,
    setSincronizadoEn: acceso.setSincronizadoEn,
    setPeriodos: datos.setPeriodos,
    setMaterias: datos.setMaterias,
    setAlumnos: datos.setAlumnos,
    setRegistrados: datos.setRegistrados,
    setInscripciones: datos.setInscripciones,
    setParciales: datos.setParciales,
    setNotas: datos.setNotas,
    setHorarios: datos.setHorarios,
    setCronograma: datos.setCronograma,
    setEventosAcademicos: datos.setEventosAcademicos,
    setProgresoPlan: datos.setProgresoPlan,
    setFinalesOcultosPorAlumno: datos.setFinalesOcultosPorAlumno,
    setAvisos: datos.setAvisos,
    setInvitacionesGrupo: datos.setInvitacionesGrupo,
    setInvitacionesGrupoEnviadas: datos.setInvitacionesGrupoEnviadas,
    setNotasManualesCampus: datos.setNotasManualesCampus,
    setRecursosMateria: datos.setRecursosMateria,
    setNotasInputs: datos.setNotasInputs,
    setNotasTareasInputs: datos.setNotasTareasInputs,
    setMateriaSel: admin.setMateriaSel,
    setMateriaParcialSel: admin.setMateriaParcialSel,
    setMateriaHorarioSel: admin.setMateriaHorarioSel,
    setMateriaRanking: ui.setMateriaRanking
  });

  const { pausarRefrescoRef } = ui;

  useEffect(() => {
    pausarRefrescoRef.current = Boolean(
      acceso.modalPasswordOpen
      || admin.hayModalAbierto
      || ui.syncPickerAbierto
      || ui.syncCuentaFuente !== null
      || ui.driveAbierto
    );
  }, [
    pausarRefrescoRef,
    acceso.modalPasswordOpen,
    admin.hayModalAbierto,
    ui.syncPickerAbierto,
    ui.syncCuentaFuente,
    ui.driveAbierto
  ]);

  const portalAcceso = usePortalAcceso({
    setIniciado: ui.setIniciado,
    setUsuarioActual: acceso.setUsuarioActual,
    setRolUsuario: acceso.setRolUsuario,
    setOrigenCuenta: acceso.setOrigenCuenta,
    setUgrUsuarioCuenta: acceso.setUgrUsuarioCuenta,
    setMostrarAvisoInicio: ui.setMostrarAvisoInicio,
    inputUser: acceso.inputUser,
    inputPass: acceso.inputPass,
    registroPass: acceso.registroPass,
    registroConfirmacion: acceso.registroConfirmacion,
    setInputUser: acceso.setInputUser,
    setInputPass: acceso.setInputPass,
    setRegistroPass: acceso.setRegistroPass,
    setRegistroConfirmacion: acceso.setRegistroConfirmacion,
    setErrorLogin: acceso.setErrorLogin,
    setEnviandoAcceso: acceso.setEnviandoAcceso,
    usuarioActual: acceso.usuarioActual,
    userPassChange: acceso.userPassChange,
    currentPassChange: acceso.currentPassChange,
    nuevoUserChange: acceso.nuevoUserChange,
    newPassChange: acceso.newPassChange,
    setUserPassChange: acceso.setUserPassChange,
    setNuevoUserChange: acceso.setNuevoUserChange,
    setCurrentPassChange: acceso.setCurrentPassChange,
    setNewPassChange: acceso.setNewPassChange,
    setMsgPassChange: acceso.setMsgPassChange,
    setModalPasswordOpen: acceso.setModalPasswordOpen,
    cargarBD
  });

  const acciones = useTableroAcciones({
    cargarBD,
    usuarioActual: acceso.usuarioActual,
    esAdmin,
    materias: datos.materias,
    inscripciones: datos.inscripciones,
    parciales: datos.parciales,
    notas: datos.notas,
    notasInputs: datos.notasInputs,
    notasTareasInputs: datos.notasTareasInputs,
    materiasExpandidas: ui.materiasExpandidas,
    materiasDesplegadas: ui.materiasDesplegadas,
    setPestana: ui.setPestana,
    setMateriasExpandidas: ui.setMateriasExpandidas,
    setMateriasDesplegadas: ui.setMateriasDesplegadas,
    setAlumnosDesplegados: ui.setAlumnosDesplegados,
    setNotasDesplegadas: ui.setNotasDesplegadas,
    setNotasInputs: datos.setNotasInputs,
    setNotasTareasInputs: datos.setNotasTareasInputs,
    setTareaFoco: ui.setTareaFoco,
    setTareaFocoVisible: ui.setTareaFocoVisible,
    setProgresoPlanEnEdicion: admin.setProgresoPlanEnEdicion,
    nuevoAlumnoNombre: admin.nuevoAlumnoNombre,
    setNuevoAlumnoNombre: admin.setNuevoAlumnoNombre,
    alumnoEnEdicion: admin.alumnoEnEdicion,
    setAlumnoEnEdicion: admin.setAlumnoEnEdicion,
    nuevaMateriaNombre: admin.nuevaMateriaNombre,
    setNuevaMateriaNombre: admin.setNuevaMateriaNombre,
    nuevoMateriaAnio: admin.nuevoMateriaAnio,
    nuevoMateriaCuatrimestre: admin.nuevoMateriaCuatrimestre,
    materiaCondicionesEnEdicion: admin.materiaCondicionesEnEdicion,
    setMateriaCondicionesEnEdicion: admin.setMateriaCondicionesEnEdicion,
    materiaEnEdicion: admin.materiaEnEdicion,
    setMateriaEnEdicion: admin.setMateriaEnEdicion,
    nombreTarea: admin.nombreTarea,
    materiaSel: admin.materiaSel,
    fechaInicio: admin.fechaInicio,
    fechaFin: admin.fechaFin,
    detallesTarea: admin.detallesTarea,
    unidadTarea: admin.unidadTarea,
    tareaConNota: admin.tareaConNota,
    modoEntregaTarea: admin.modoEntregaTarea,
    cupoMaximo: admin.cupoMaximo,
    tipoTarea: admin.tipoTarea,
    setNombreTarea: admin.setNombreTarea,
    setFechaInicio: admin.setFechaInicio,
    setFechaFin: admin.setFechaFin,
    setDetallesTarea: admin.setDetallesTarea,
    setUnidadTarea: admin.setUnidadTarea,
    setTareaConNota: admin.setTareaConNota,
    setModoEntregaTarea: admin.setModoEntregaTarea,
    setCupoMaximo: admin.setCupoMaximo,
    setTipoTarea: admin.setTipoTarea,
    tareaEnEdicion: admin.tareaEnEdicion,
    setTareaEnEdicion: admin.setTareaEnEdicion,
    materiaHorarioSel: admin.materiaHorarioSel,
    diaHorario: admin.diaHorario,
    horaInicioHorario: admin.horaInicioHorario,
    horaFinHorario: admin.horaFinHorario,
    aulaHorario: admin.aulaHorario,
    setHoraInicioHorario: admin.setHoraInicioHorario,
    setHoraFinHorario: admin.setHoraFinHorario,
    setAulaHorario: admin.setAulaHorario,
    materiaParcialSel: admin.materiaParcialSel,
    nombreParcial: admin.nombreParcial,
    fechaParcial: admin.fechaParcial,
    detallesParcial: admin.detallesParcial,
    parcialEnEdicion: admin.parcialEnEdicion,
    setNombreParcial: admin.setNombreParcial,
    setFechaParcial: admin.setFechaParcial,
    setDetallesParcial: admin.setDetallesParcial,
    setParcialEnEdicion: admin.setParcialEnEdicion,
    setMateriaParcialSel: admin.setMateriaParcialSel
  });

  const navegarA = useCallback(
    (destino: PortalPestana) => {
      setTareaFoco(null);
      setPestana(destino);
      window.scrollTo({ top: 0, behavior: 'instant' });
    },
    [setPestana, setTareaFoco]
  );

  const derivados = useMemo(
    () => armarDerivadosTablero({
      usuarioActual: acceso.usuarioActual,
      materias: datos.materias,
      parciales: datos.parciales,
      horarios: datos.horarios,
      cronograma: datos.cronograma,
      eventosAcademicos: datos.eventosAcademicos,
      inscripciones: datos.inscripciones,
      notas: datos.notas,
      alumnos: datos.alumnos,
      novedades: ui.novedades,
      avisos: datos.avisos,
      invitacionesGrupo: datos.invitacionesGrupo,
      notasManualesCampus: datos.notasManualesCampus,
      mesCalendario: ui.mesCalendario,
      materiasMisCursadas,
      materiaRankingVisible,
      alumnoComparar: ui.alumnoComparar
    }),
    [
      acceso.usuarioActual,
      datos.materias,
      datos.parciales,
      datos.horarios,
      datos.cronograma,
      datos.eventosAcademicos,
      datos.inscripciones,
      datos.notas,
      datos.alumnos,
      datos.avisos,
      datos.invitacionesGrupo,
      datos.notasManualesCampus,
      ui.novedades,
      ui.mesCalendario,
      materiasMisCursadas,
      materiaRankingVisible,
      ui.alumnoComparar
    ]
  );

  const diasPagina = useMemo(() => diasDesdeCreacionPortal(), []);

  const responderInvitacionGrupo = useCallback(
    async (invitacionId: string, aceptar: boolean) => {
      const resultado = await responderInvitacionGrupoAction(invitacionId, aceptar);
      if (resultado.exito) await cargarBD(false);
      return resultado;
    },
    [cargarBD]
  );

  const marcarNotificacionesVistas = useCallback(
    (ids: string[]) => {
      if (!usuarioActual) return;
      marcarNotificacionesVistasEnStorage(
        usuarioActual,
        notificacionesVistas,
        ids,
        setNotificacionesVistas
      );
    },
    [usuarioActual, notificacionesVistas, setNotificacionesVistas]
  );

  const abrirModalPassword = useCallback(() => {
    if (!usuarioActual) return;
    setUserPassChange(usuarioActual);
    setNuevoUserChange(usuarioActual);
    setModalPasswordOpen(true);
  }, [usuarioActual, setModalPasswordOpen, setNuevoUserChange, setUserPassChange]);

  const cerrarModalPassword = useCallback(() => {
    setModalPasswordOpen(false);
    setMsgPassChange({ tipo: '', texto: '' });
  }, [setModalPasswordOpen, setMsgPassChange]);

  const tableroVacio =
    acceso.origenCuenta === 'propio' && datos.materias.length === 0 && !ui.cargando;

  return {
    datos,
    ui,
    acceso,
    admin,
    esAdmin,
    plan,
    cargarBD,
    portalAcceso,
    acciones,
    navegarA,
    derivados,
    diasPagina,
    marcarNotificacionesVistas,
    responderInvitacionGrupo,
    abrirModalPassword,
    cerrarModalPassword,
    materiasMisCursadas,
    materiaRankingVisible,
    porcentajeCarrera,
    tableroVacio
  };
}

export type TableroPortalViewModel = ReturnType<typeof useTableroPortal>;
