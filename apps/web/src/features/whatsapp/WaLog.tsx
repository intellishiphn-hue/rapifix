import { CheckCheck } from "lucide-react";
import { formatPhone, WA_DELIVERY_LABELS, WA_OUTBOX_STATUS_LABELS, type WaDelivery, type WaOutboxStatus } from "@rapifix/shared";
import type { TimestampLike } from "@rapifix/shared";
import { formatDate } from "@/lib/format";
import { Badge } from "@/components/ui/Badge";

export const WA_STATUS_TONE: Record<WaOutboxStatus, "gray" | "blue" | "green" | "red" | "amber"> = {
  queued: "amber", sending: "blue", sent: "green", failed: "red", cancelled: "gray",
};

export interface WaLogRow {
  id: string;
  name: string;
  to: string;
  body: string;
  context: string;
  at: TimestampLike | null | undefined;
  /** "manual" = se abrió WhatsApp a mano (sin estado de envío) */
  mode?: "manual" | "auto";
  status?: WaOutboxStatus;
  error?: string | null;
  delivery?: WaDelivery | null;
  provider?: string;
  /** programado para más tarde */
  scheduledFor?: TimestampLike | null;
}

/** Bitácora corta de WhatsApp: a quién, cuándo, estado (en cola, enviado, falló con motivo, cancelado). */
export function WaLog({ rows, empty = "Todavía no hay mensajes." }: { rows: WaLogRow[]; empty?: string }) {
  if (!rows.length) return <p className="rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-400">{empty}</p>;
  return (
    <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
      {rows.map((m) => (
        <li key={m.id} className="px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 truncate text-sm font-semibold text-slate-900">{m.name || formatPhone(m.to)}</span>
            {m.mode === "manual" ? (
              <Badge tone="gray">Manual</Badge>
            ) : m.status ? (
              <Badge tone={WA_STATUS_TONE[m.status]}>{m.status === "queued" && m.scheduledFor ? "Programado" : WA_OUTBOX_STATUS_LABELS[m.status]}</Badge>
            ) : null}
            {m.status === "sent" && m.delivery && m.delivery !== "sent" && (
              <span className="inline-flex items-center gap-0.5 text-xs font-medium text-emerald-700"><CheckCheck className="h-3.5 w-3.5" />{WA_DELIVERY_LABELS[m.delivery]}</span>
            )}
            <span className="ml-auto whitespace-nowrap text-xs text-slate-500">{formatDate(m.at, true)}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-slate-500">
            <span>{m.context}</span>
            {m.provider === "wasender" && <span>· Automático</span>}
            {m.status === "queued" && m.scheduledFor && <span>· sale {formatDate(m.scheduledFor, true)}</span>}
          </div>
          <p className="mt-0.5 line-clamp-1 text-xs text-slate-600">{m.body.replace(/\n+/g, " ")}</p>
          {m.error && m.status !== "sent" && <p className="mt-0.5 text-xs text-red-700">Motivo: {m.error}</p>}
        </li>
      ))}
    </ul>
  );
}
