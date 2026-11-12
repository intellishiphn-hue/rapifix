import { useState } from "react";
import { Link } from "react-router-dom";
import { HeartHandshake } from "lucide-react";
import { FOLLOW_UP_WINDOW_DAYS, followUpDueLabel, formatPhone, hnDayKey, type WorkOrder } from "@rapifix/shared";
import { formatRelative, toDate } from "@/lib/format";
import { Badge } from "@/components/ui/Badge";
import { Card, CardHeader } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Feedback";
import { PlateTag } from "@/features/vehicles/VehicleCard";
import { useFollowUps, useMainServices } from "./api";
import { dayLabel, FollowUpResultButton, FollowUpResultDialog, SendFollowUpButton } from "./FollowUpActions";

const deliveredLabel = (o: WorkOrder) => {
  const d = toDate(o.deliveredAt);
  return d ? dayLabel(hnDayKey(d), { weekday: "short", day: "numeric", month: "short" }) : "";
};

/**
 * Dashboard (recepción, gerencia y administración): clientes a los que toca escribirles hoy para
 * preguntar cómo quedó su vehículo. Los que no se hicieron el día que tocaba siguen como atrasados.
 */
export function FollowUpsCard() {
  const [all, setAll] = useState(false);
  // El diálogo de resultado vive aquí: al cerrar el seguimiento la fila sale de la lista y el diálogo sigue
  const [resultFor, setResultFor] = useState<WorkOrder | null>(null);
  const { rows, loading, error } = useFollowUps(all);
  const services = useMainServices(rows.map((r) => r.order));
  const today = rows.filter((r) => !r.overdue).length;
  const late = rows.length - today;

  return (
    <Card data-testid="followups-card">
      <CardHeader
        title={<span className="flex items-center gap-2"><HeartHandshake className="h-4 w-4 text-brand-600" />Seguimientos de hoy</span>}
        description={loading ? undefined : rows.length
          ? `${today} para hoy${late ? ` · ${late} atrasado(s)` : ""} · pregúntele al cliente cómo quedó su vehículo`
          : undefined}
      />
      <div className="px-5 pb-4">
        {error ? (
          <p className="py-4 text-sm text-amber-700">No se pudieron cargar los seguimientos: {error}</p>
        ) : loading ? (
          <div className="space-y-2"><Skeleton className="h-16" /><Skeleton className="h-16" /></div>
        ) : !rows.length ? (
          <p className="py-6 text-center text-sm text-slate-500">
            No hay seguimientos pendientes{all ? "" : ` en los últimos ${FOLLOW_UP_WINDOW_DAYS} días`}. Al entregar un vehículo, aparece aquí el día hábil siguiente.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {rows.map(({ order: o, followUp: f, overdue, lateDays }) => {
              const servicio = services.get(o.id) || o.reason || "";
              const sent = f.status === "sent";
              return (
                <li key={o.id} className="flex flex-col gap-2.5 py-3 sm:flex-row sm:items-center sm:gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <PlateTag plate={o.vehicle.plate} />
                      <Link to={`/ordenes/${o.id}`} className="truncate text-sm font-semibold text-slate-900 hover:text-brand-700">{o.customer.fullName}</Link>
                      <Badge tone={overdue ? "red" : "blue"}>{followUpDueLabel({ overdue, lateDays })}</Badge>
                      {sent && <Badge tone="green">Enviado</Badge>}
                    </div>
                    <div className="mt-1 text-xs text-slate-500">
                      <span className="text-slate-700">{o.vehicle.make} {o.vehicle.model} {o.vehicle.year}</span>
                      {" · "}<Link to={`/ordenes/${o.id}`} className="hover:text-brand-700">{o.code}</Link>
                      {" · "}Entregado {deliveredLabel(o)}
                    </div>
                    {servicio && <div className="mt-0.5 truncate text-xs text-slate-500">Servicio: <span className="text-slate-700">{servicio}</span></div>}
                    {sent ? (
                      <div className="mt-0.5 text-xs text-emerald-700">Enviado {formatRelative(f.sentAt)} por {f.sentByName}. ¿Qué respondió?</div>
                    ) : !(o.customer.whatsapp || o.customer.phone) ? (
                      <div className="mt-0.5 text-xs text-amber-700">Sin teléfono registrado</div>
                    ) : (
                      <div className="mt-0.5 text-xs text-slate-400 sm:hidden">{formatPhone(o.customer.whatsapp || o.customer.phone)}</div>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {sent ? (
                      <>
                        <FollowUpResultButton order={o} variant="primary" onOpen={setResultFor} />
                        <SendFollowUpButton order={o} servicio={servicio} label="Reenviar" variant="secondary" />
                      </>
                    ) : (
                      <>
                        <SendFollowUpButton order={o} servicio={servicio} />
                        <FollowUpResultButton order={o} label="Resultado" onOpen={setResultFor} />
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-2 text-sm font-semibold text-brand-700 hover:underline">
          {all ? `Ver solo los últimos ${FOLLOW_UP_WINDOW_DAYS} días` : "Ver todos los pendientes"}
        </button>
      </div>
      {resultFor && <FollowUpResultDialog order={resultFor} open onClose={() => setResultFor(null)} />}
    </Card>
  );
}
