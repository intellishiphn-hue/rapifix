import { useEffect, useState } from "react";
import { HeartHandshake } from "lucide-react";
import { FOLLOW_UP_RESULT_LABELS, hnDayKey, mainServiceOf, orderFollowUp, type WorkOrder } from "@rapifix/shared";
import { formatDate, formatRelative } from "@/lib/format";
import { cn } from "@/lib/cn";
import { Badge } from "@/components/ui/Badge";
import { fetchApprovedQuotes } from "@/features/reports/data";
import { dayLabel, FollowUpResultButton, ProblemNextSteps, SendFollowUpButton } from "./FollowUpActions";

/**
 * Detalle de una orden entregada: estado del seguimiento post-servicio (interno, el cliente no lo ve)
 * con los mismos botones de la tarjeta del Dashboard.
 */
export function FollowUpNotice({ order }: { order: WorkOrder }) {
  const f = orderFollowUp(order);
  const [servicio, setServicio] = useState("");
  useEffect(() => {
    let alive = true;
    if (!f || !f.open) return;
    fetchApprovedQuotes([order]).then((m) => alive && setServicio(mainServiceOf(m.get(order.id)?.items))).catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id, f?.open]);
  if (!f) return null;

  const today = hnDayKey(Date.now());
  const svc = servicio || order.reason || "";
  const due = f.dueDay === today ? "hoy" : dayLabel(f.dueDay);
  const late = f.open && f.dueDay < today;
  const problem = f.status === "done" && f.result === "problem";

  let text: React.ReactNode;
  let badge: React.ReactNode = null;
  if (f.status === "pending") {
    text = f.dueDay > today ? `Programado para el ${due}: escribirle al cliente para saber cómo quedó su vehículo.` : late ? `Tocaba el ${due} y aún no se ha enviado.` : "Toca hoy: escribirle al cliente para saber cómo quedó su vehículo.";
    badge = <Badge tone={late ? "red" : "blue"}>{late ? "Atrasado" : "Pendiente"}</Badge>;
  } else if (f.status === "sent") {
    text = `Enviado ${formatRelative(f.sentAt)} por ${f.sentByName}. Registre lo que respondió el cliente.`;
    badge = <Badge tone="green">Enviado</Badge>;
  } else if (f.status === "done") {
    text = <>{problem ? <>Cliente <b>reportó un problema</b>{f.note ? `: ${f.note}` : ""}</> : <>Cliente reporta: <b>{FOLLOW_UP_RESULT_LABELS.ok.toLowerCase()}</b>{f.note ? `. ${f.note}` : ""}</>}<span className="text-slate-500"> · {f.resolvedByName}, {formatDate(f.resolvedAt, true)}</span></>;
    badge = <Badge tone={problem ? "amber" : "green"}>{problem ? "Reportó un problema" : "Todo bien"}</Badge>;
  } else {
    text = <>Descartado{f.dismissReason ? `: ${f.dismissReason}` : ""}<span className="text-slate-500"> · {f.resolvedByName}, {formatDate(f.resolvedAt, true)}</span></>;
    badge = <Badge tone="gray">Descartado</Badge>;
  }

  return (
    <div
      className={cn("flex flex-col gap-3 border-t border-slate-100 px-5 py-4 sm:flex-row sm:items-center", problem ? "bg-amber-50/70" : f.open ? "bg-brand-50/50" : "bg-slate-50/60")}
      data-testid="followup-notice"
    >
      <div className="min-w-0 flex-1 text-sm">
        <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
          <HeartHandshake className="h-4 w-4 text-brand-600" />Seguimiento post-servicio {badge}
          <span className="text-xs font-normal text-slate-400">Interno, el cliente no lo ve</span>
        </div>
        <div className="mt-0.5 text-slate-700">{text}</div>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {f.status === "pending" && <SendFollowUpButton order={order} servicio={svc} />}
        {f.open && <FollowUpResultButton order={order} variant={f.status === "sent" ? "primary" : "secondary"} />}
        {problem && <ProblemNextSteps order={order} />}
      </div>
    </div>
  );
}
