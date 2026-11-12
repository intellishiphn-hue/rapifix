import { useEffect, useMemo, useState } from "react";
import { collection, limit, query, Timestamp, where } from "firebase/firestore";
import {
  followUpQueryStart, followUpsDue, hnDayKey, mainServiceOf, orderCol,
  type FollowUpActionInput, type FollowUpRow, type FollowUpStatus, type Quote, type WorkOrder,
} from "@rapifix/shared";
import { callable, db, TENANT_ID } from "@/lib/firebase";
import { useQueryData } from "@/lib/firestore/hooks";
import { fetchApprovedQuotes } from "@/features/reports/data";

/** Marcar enviado, registrar resultado o descartar (solo recepción, gerencia y administración). */
export const updateOrderFollowUp = callable<FollowUpActionInput, { status: FollowUpStatus; open: boolean }>("updateOrderFollowUp");

const HN_OFFSET = 6 * 3600 * 1000;
const dayStart = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!) + HN_OFFSET);
};

/**
 * Seguimientos que tocan hoy y los atrasados (últimos 7 días; con `all`, todos los abiertos).
 * Lee las órdenes entregadas recientes (un solo campo de fecha: no requiere índices compuestos) y,
 * con `all`, también las que tienen el seguimiento abierto.
 */
export function useFollowUps(all: boolean) {
  const today = hnDayKey(Date.now());
  const since = followUpQueryStart(today);
  const recent = useQueryData<WorkOrder>(
    query(collection(db, orderCol.workOrders(TENANT_ID)), where("deliveredAt", ">=", Timestamp.fromDate(dayStart(since))), limit(400)),
    `followups-recent-${since}`,
  );
  const open = useQueryData<WorkOrder>(
    all ? query(collection(db, orderCol.workOrders(TENANT_ID)), where("followUp.open", "==", true), limit(400)) : null,
    `followups-open-${all}`,
  );
  const rows = useMemo(() => {
    const byId = new Map<string, WorkOrder>();
    for (const o of [...recent.data, ...open.data]) byId.set(o.id, o);
    return followUpsDue([...byId.values()], today, { all });
  }, [recent.data, open.data, today, all]);
  // Cuántos atrasados quedan fuera de la ventana (para el botón "Ver todos")
  return { rows, today, loading: recent.loading || (all && open.loading), error: recent.error ?? open.error };
}

/** Servicio principal de cada orden (de su cotización aprobada). */
export function useMainServices(orders: WorkOrder[]): Map<string, string> {
  const ids = orders.map((o) => o.id).sort().join(",");
  const [map, setMap] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    let alive = true;
    if (!orders.length) return;
    fetchApprovedQuotes(orders)
      .then((quotes: Map<string, Quote>) => {
        if (!alive) return;
        setMap(new Map([...quotes].map(([id, q]) => [id, mainServiceOf(q.items)])));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  return map;
}

export type { FollowUpRow };
