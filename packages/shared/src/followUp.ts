import { z } from "zod";
import { hnDayKey } from "./operations";
import { addDays as addDayKey, weekdayOf } from "./publicAppointment";
import type { TimestampLike } from "./types";

/**
 * Seguimiento post-servicio: el día hábil siguiente a la entrega de una orden, recepción le escribe al
 * cliente para preguntar cómo quedó el vehículo. Se guarda en la propia orden (`workOrders.followUp`),
 * lo escribe solo el servidor (callable `updateOrderFollowUp` y la entrega en `changeWorkOrderStatus`).
 * Lógica pura aquí para poder probarla.
 */

export const FOLLOW_UP_STATUSES = ["pending", "sent", "done", "dismissed"] as const;
export type FollowUpStatus = (typeof FOLLOW_UP_STATUSES)[number];
export const FOLLOW_UP_RESULTS = ["ok", "problem"] as const;
export type FollowUpResult = (typeof FOLLOW_UP_RESULTS)[number];

export const FOLLOW_UP_STATUS_LABELS: Record<FollowUpStatus, string> = {
  pending: "Pendiente",
  sent: "Enviado, esperando respuesta",
  done: "Hecho",
  dismissed: "Descartado",
};
export const FOLLOW_UP_RESULT_LABELS: Record<FollowUpResult, string> = {
  ok: "Todo bien",
  problem: "Reportó un problema",
};
/** Motivos rápidos para descartar (se puede escribir otro). */
export const FOLLOW_UP_DISMISS_REASONS = ["Sin respuesta", "No aplica"] as const;

export interface OrderFollowUp {
  /** día en que toca escribirle (YYYY-MM-DD, hora de Honduras) */
  dueDay: string;
  status: FollowUpStatus;
  /** pendiente o enviado sin resultado (para consultar los abiertos con un solo campo) */
  open: boolean;
  createdAt?: TimestampLike | null;
  sentAt?: TimestampLike | null;
  sentBy?: string | null;
  sentByName?: string | null;
  /** "auto": por la cola de WhatsApp automático; "manual": se abrió WhatsApp */
  sentVia?: "auto" | "manual" | null;
  result?: FollowUpResult | null;
  note?: string | null;
  dismissReason?: string | null;
  resolvedAt?: TimestampLike | null;
  resolvedBy?: string | null;
  resolvedByName?: string | null;
}

/**
 * Órdenes entregadas ANTES de este cambio no tienen seguimiento guardado. Se les muestra uno (y se guarda
 * al primer uso) solo si se entregaron desde este día: el anterior a la puesta en marcha (11 nov 2026).
 * Las más viejas no generan seguimientos retroactivos.
 */
export const FOLLOW_UP_SINCE_DAY = "2026-11-11";
/** Días que el taller no abre (0 = domingo). Sábado sí abre. */
export const FOLLOW_UP_CLOSED_WEEKDAYS: readonly number[] = [0];
/** La tarjeta del Dashboard muestra los de los últimos 7 días; "Ver todos" muestra los abiertos más viejos. */
export const FOLLOW_UP_WINDOW_DAYS = 7;


/** Día hábil siguiente a la entrega (hora de Honduras): de lunes a viernes al día siguiente, sábado al lunes. */
export function followUpDueDay(deliveredAt: Date | number, closed: readonly number[] = FOLLOW_UP_CLOSED_WEEKDAYS): string {
  let day = addDayKey(hnDayKey(deliveredAt), 1);
  for (let i = 0; i < 7 && closed.includes(weekdayOf(day)); i++) day = addDayKey(day, 1);
  return day;
}

/** Seguimiento nuevo al entregar. */
export function newFollowUp(deliveredAt: Date | number): Pick<OrderFollowUp, "dueDay" | "status" | "open"> {
  return { dueDay: followUpDueDay(deliveredAt), status: "pending", open: true };
}

const ms = (t: TimestampLike | null | undefined) => (t && typeof t.toMillis === "function" ? t.toMillis() : null);

/**
 * Seguimiento de una orden: el guardado, o uno "virtual" pendiente si se entregó desde FOLLOW_UP_SINCE_DAY
 * y aún no tiene (órdenes entregadas justo antes del cambio). Null si no aplica.
 */
export function orderFollowUp(order: { status: string; deliveredAt?: TimestampLike | null; followUp?: OrderFollowUp | null }): (OrderFollowUp & { virtual?: boolean }) | null {
  if (order.status !== "DELIVERED") return null;
  if (order.followUp?.dueDay) return order.followUp;
  const at = ms(order.deliveredAt);
  if (at == null || hnDayKey(at) < FOLLOW_UP_SINCE_DAY) return null;
  return { ...newFollowUp(at), virtual: true };
}

export interface FollowUpRow<O> {
  order: O;
  followUp: OrderFollowUp & { virtual?: boolean };
  /** no se hizo el día que tocaba */
  overdue: boolean;
  /** días de atraso */
  lateDays: number;
}

/**
 * Seguimientos a mostrar hoy: abiertos cuyo día ya llegó. Por defecto solo los de los últimos 7 días
 * (`all` muestra todos los abiertos). Primero los de hoy, luego los atrasados del más reciente al más viejo.
 */
export function followUpsDue<O extends { status: string; deliveredAt?: TimestampLike | null; followUp?: OrderFollowUp | null }>(
  orders: O[],
  today: string,
  opts: { all?: boolean } = {},
): FollowUpRow<O>[] {
  const from = addDayKey(today, -FOLLOW_UP_WINDOW_DAYS);
  const rows: FollowUpRow<O>[] = [];
  for (const order of orders) {
    const f = orderFollowUp(order);
    if (!f || !f.open || f.dueDay > today) continue;
    if (!opts.all && f.dueDay < from) continue;
    const lateDays = Math.round((Date.UTC(...ymd(today)) - Date.UTC(...ymd(f.dueDay))) / 86400000);
    rows.push({ order, followUp: f, overdue: f.dueDay < today, lateDays });
  }
  return rows.sort((a, b) => (a.followUp.dueDay === b.followUp.dueDay ? 0 : a.followUp.dueDay < b.followUp.dueDay ? 1 : -1));
}
const ymd = (k: string): [number, number, number] => {
  const [y, m, d] = k.split("-").map(Number);
  return [y!, m! - 1, d!];
};

/** Fecha mínima de entrega para leer los seguimientos de la ventana (el más lento: sábado → lunes). */
export function followUpQueryStart(today: string): string {
  return addDayKey(today, -(FOLLOW_UP_WINDOW_DAYS + 3));
}

export const followUpActionSchema = z.discriminatedUnion("action", [
  z.object({ orderId: z.string().min(1).max(60), action: z.literal("sent"), via: z.enum(["auto", "manual"]).optional() }),
  z.object({ orderId: z.string().min(1).max(60), action: z.literal("result"), result: z.enum(FOLLOW_UP_RESULTS), note: z.string().trim().max(500).optional() }),
  z.object({ orderId: z.string().min(1).max(60), action: z.literal("dismiss"), reason: z.string().trim().max(200).optional() }),
]);
export type FollowUpActionInput = z.infer<typeof followUpActionSchema>;

/** Texto del evento INTERNO del historial de la orden (no lo ve el cliente). */
export function followUpEventText(input: FollowUpActionInput, actor: string): string {
  switch (input.action) {
    case "sent":
      return `Seguimiento post-servicio enviado por ${actor}${input.via === "auto" ? " (WhatsApp automático)" : ""}`;
    case "result":
      return `Seguimiento post-servicio: cliente reporta ${input.result === "ok" ? "que todo está bien" : "un problema"}${input.note ? `. ${input.note}` : ""} (registrado por ${actor})`;
    case "dismiss":
      return `Seguimiento post-servicio descartado por ${actor}${input.reason ? `: ${input.reason}` : ""}`;
  }
}

/** Cambios a guardar en `followUp` (sin las fechas, que pone el servidor). */
export function applyFollowUpAction(
  current: Pick<OrderFollowUp, "dueDay" | "status" | "open"> & Partial<OrderFollowUp>,
  input: FollowUpActionInput,
  actor: { uid: string; name: string },
): Partial<OrderFollowUp> {
  switch (input.action) {
    case "sent":
      // Mandar de nuevo después de un resultado no lo reabre
      return current.status === "done" || current.status === "dismissed"
        ? { sentBy: actor.uid, sentByName: actor.name, sentVia: input.via ?? "manual" }
        : { status: "sent", open: true, sentBy: actor.uid, sentByName: actor.name, sentVia: input.via ?? "manual" };
    case "result":
      return { status: "done", open: false, result: input.result, note: input.note || null, dismissReason: null, resolvedBy: actor.uid, resolvedByName: actor.name };
    case "dismiss":
      return { status: "dismissed", open: false, result: null, dismissReason: input.reason || null, resolvedBy: actor.uid, resolvedByName: actor.name };
  }
}

/** "Hoy", "Atrasado 1 día", "Atrasado 3 días" */
export function followUpDueLabel(row: { overdue: boolean; lateDays: number }): string {
  if (!row.overdue) return "Hoy";
  return `Atrasado ${row.lateDays} ${row.lateDays === 1 ? "día" : "días"}`;
}

/** Servicio principal de una orden (para la tarjeta y {{servicio}}): la línea de mano de obra o servicio de mayor monto. */
export function mainServiceOf(items: Array<{ type: string; description: string; lineTotal: number }> | null | undefined): string {
  const work = (items ?? []).filter((it) => it.type === "labor" || it.type === "service");
  const pick = (work.length ? work : items ?? []).reduce<{ description: string; lineTotal: number } | null>((a, it) => (!a || it.lineTotal > a.lineTotal ? it : a), null);
  return pick?.description.trim() ?? "";
}
