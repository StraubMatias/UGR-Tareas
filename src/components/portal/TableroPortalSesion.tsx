'use client';

import { etiquetaMateria } from '../../core/cursada';
import type { TableroPortalViewModel } from '../../hooks/useTableroPortal';
import BarraSesionPortal from './BarraSesionPortal';
import CampanaNotificaciones from './CampanaNotificaciones';
import ModalCuentaSync from './ModalCuentaSync';
import ModalElegirDrive from './ModalElegirDrive';
import ModalElegirSyncFuente from './ModalElegirSyncFuente';
import ModalSolicitudes from './ModalSolicitudes';

export default function TableroPortalSesion({ vm }: { vm: TableroPortalViewModel }) {
  const { ui, acceso, esAdmin, plan, derivados, cargarBD, portalAcceso, navegarA, abrirModalPassword, marcarNotificacionesVistas, responderInvitacionGrupo } = vm;
  const usuario = acceso.usuarioActual;
  if (!usuario) return null;

  // Extraer los códigos de materias promocionadas/aprobadas del plan de estudio
  const materiasPromocionadasCodigos = plan.materiasAprobadasUsuario.map(m => m.codigo);

  return (
    <>
      <BarraSesionPortal
        campana={
          <CampanaNotificaciones
            contenedorRef={ui.notificacionesRef}
            notificaciones={derivados.notificaciones}
            notificacionesVistas={ui.notificacionesVistas}
            abiertas={ui.notificacionesAbiertas}
            onToggleAbiertas={() => ui.setNotificacionesAbiertas((abiertas) => !abiertas)}
            onMarcarVistas={marcarNotificacionesVistas}
            onNavegar={(pestanaDestino) => {
              navegarA(pestanaDestino);
              ui.setNotificacionesAbiertas(false);
            }}
            onResponderInvitacion={responderInvitacionGrupo}
            etiquetaMateria={etiquetaMateria}
          />
        }
        esAdmin={esAdmin}
        onAbrirSync={() => ui.setSyncPickerAbierto(true)}
        onAbrirSolicitudes={() => ui.setConstanciasSiuAbierto(true)}
        onAbrirPassword={abrirModalPassword}
        onAbrirAdmin={() => navegarA('admin')}
        onSalir={portalAcceso.cerrarSesionLocal}
      />
      {ui.syncPickerAbierto && !ui.syncCuentaFuente && (
        <ModalElegirSyncFuente
          onCerrar={() => ui.setSyncPickerAbierto(false)}
          onElegirUgr={() => {
            ui.setSyncPickerAbierto(false);
            ui.setSyncCuentaFuente('ugr');
          }}
          onElegirSiu={() => {
            ui.setSyncPickerAbierto(false);
            ui.setSyncCuentaFuente('siu');
          }}
        />
      )}
      {ui.syncCuentaFuente && (
        <ModalCuentaSync
          usuario={usuario}
          fuente={ui.syncCuentaFuente}
          usarCredencialesServidor={esAdmin}
          onCerrar={() => {
            ui.setSyncCuentaFuente(null);
            ui.setSyncPickerAbierto(false);
          }}
          onCompletado={() => { void cargarBD(false); }}
          onInterrumpida={() => { void cargarBD(false); }}
        />
      )}
      {ui.driveAbierto && (
        <ModalElegirDrive onCerrar={() => ui.setDriveAbierto(false)} />
      )}
      {ui.constanciasSiuAbierto && (
        <ModalSolicitudes
          esAdmin={esAdmin}
          materiasPromocionadas={materiasPromocionadasCodigos}
          onCerrar={() => ui.setConstanciasSiuAbierto(false)}
        />
      )}
    </>
  );
}
