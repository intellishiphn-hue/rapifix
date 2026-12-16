import { useCallback, useEffect, useState } from "react";
import { collection, doc, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc, where } from "firebase/firestore";
import { toast } from "sonner";
import {
  col, opsCol, waAutoSettings, waAvailability, waCol, waScheduleLabel, type MessageLog, type QueueWhatsAppInput, type WaAutoEvent, type WaAutoSettings,
  type WaAvailability, type WaOutbox, type WaProvider, type WaSenderStatusDoc, type WaStatusDoc,
} from "@rapifix/shared";
import { callable, db, TENANT_ID } from "@/lib/firebase";
import { errorMessage } from "@/lib/errors";
import { useDocData, useQueryData } from "@/lib/firestore/hooks";

export const WA_DOC_URL = "https://github.com/intellishiphn-hue/rapifix/blob/main/docs/WHATSAPP-AUTOMATICO.md";

export const WASENDER_DOC_URL = "https://github.com/intellishiphn-hue/rapifix/blob/main/docs/WHATSAPP-WASENDER.md";

export const queueWhatsApp = callable<QueueWhatsAppInput, { id: string; duplicate: boolean; scheduledFor?: number | null; provider?: WaProvider }>("queueWhatsApp");
/** Solo administración: estado de la sesión de WaSender o mensaje de prueba (la clave nunca sale del servidor). */
export const wasenderAdmin = callable<{ action: "status" } | { action: "test"; to: string }, { state?: WaSenderStatusDoc["state"]; raw?: string | null; id?: string; status?: string; error?: string | null }>("wasenderAdmin");
export const retryWhatsApp = callable<{ id: string }, { ok: boolean }>("retryWhatsApp");
export const cancelWhatsApp = callable<{ id: string }, { ok: boolean }>("cancelWhatsApp");
export const createWaWorkerToken = callable<Record<string, never>, { token: string; url: string }>("createWaWorkerToken");
export const revokeWaWorkerToken = callable<Record<string, never>, { ok: boolean }>("revokeWaWorkerToken");

const waSettingsRef = () => doc(db, col.settings(TENANT_ID), "whatsapp");
const waStatusRef = () => doc(db, waCol.status(TENANT_ID), "current");
const cloudStatusRef = () => doc(db, waCol.status(TENANT_ID), "wasender");
const outboxRef = (id: string) => doc(db, waCol.outbox(TENANT_ID), id);

export async function saveWaAutoSettings(patch: Partial<Omit<WaAutoSettings, "autoEvents">> & { autoEvents?: Partial<Record<WaAutoEvent, boolean>> }, uid: string) {
  await setDoc(waSettingsRef(), { ...patch, updatedAt: serverTimestamp(), updatedBy: uid }, { merge: true });
}

/** Reloj que avanza cada 20 s, para notar cuando la computadora del taller deja de reportar. */
function useNow(everyMs = 20_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

/** Configuración y estado en vivo del WhatsApp automático. */
export function useWaAuto(): { settings: WaAutoSettings; status: WaStatusDoc | null; cloud: WaSenderStatusDoc | null; availability: WaAvailability; loading: boolean } {
  const cfg = useDocData<Parameters<typeof waAutoSettings>[0] & { id: string }>(waSettingsRef(), `wa-settings-${TENANT_ID}`);
  const st = useDocData<WaStatusDoc & { id: string }>(waStatusRef(), `wa-status-${TENANT_ID}`);
  const cl = useDocData<WaSenderStatusDoc & { id: string }>(cloudStatusRef(), `wa-cloud-${TENANT_ID}`);
  const now = useNow();
  const settings = waAutoSettings(cfg.data);
  return { settings, status: st.data, cloud: cl.data, availability: waAvailability(settings, st.data, now, cl.data), loading: cfg.loading || st.loading };
}

/** Mensajes de WhatsApp de una orden (historial, con su estado). Sin índice compuesto: se ordena aquí. */
export function useOrderMessages(orderId: string | null, enabled = true) {
  const state = useQueryData<MessageLog & { delivery?: string | null }>(
    orderId && enabled ? query(collection(db, opsCol.messages(TENANT_ID)), where("orderId", "==", orderId), limit(50)) : null,
    `order-messages-${orderId}-${enabled}`,
  );
  const rows = [...state.data].sort((a, b) => (b.at?.toMillis?.() ?? Number.MAX_SAFE_INTEGER) - (a.at?.toMillis?.() ?? Number.MAX_SAFE_INTEGER));
  return { ...state, data: rows };
}

export function useOutbox(max = 100) {
  return useQueryData<WaOutbox>(query(collection(db, waCol.outbox(TENANT_ID)), orderBy("createdAt", "desc"), limit(max)), `waOutbox|${max}`);
}

export function useOutboxDoc(id: string | null) {
  return useDocData<WaOutbox>(id ? outboxRef(id) : null, `waOutbox-${id ?? "none"}`);
}

/** Sigue un mensaje de la cola con un aviso que cambia solo: Enviando → Enviado / No se pudo enviar. */
export function trackOutbox(id: string, name: string) {
  const toastId = `wa-${id}`;
  toast.loading(`Enviando mensaje a ${name}…`, { id: toastId });
  let done = false;
  const finish = () => {
    done = true;
    unsub();
    clearTimeout(timer);
  };
  const unsub = onSnapshot(outboxRef(id), (snap) => {
    const m = snap.data() as WaOutbox | undefined;
    if (!m || done) return;
    if (m.status === "sent") {
      toast.success(`Mensaje enviado a ${name}`, { id: toastId });
      finish();
    } else if (m.status === "failed" || m.status === "cancelled") {
      toast.error(`No se pudo enviar el mensaje a ${name}${m.error ? `: ${m.error}` : ""}`, { id: toastId, duration: 10_000 });
      finish();
    }
  }, () => {
    toast.dismiss(toastId);
    finish();
  });
  const timer = setTimeout(() => {
    if (done) return;
    toast.message(`El mensaje para ${name} sigue en cola. Revíselo en WhatsApp → En cola.`, { id: toastId });
    finish();
  }, 90_000);
}

/** Aviso cuando el mensaje de WaSender quedó programado para la siguiente apertura. */
export function toastScheduled(name: string, atMs: number) {
  toast.success(`Aviso automático para ${name} programado: sale ${waScheduleLabel(atMs, Date.now())} (fuera de la franja para automáticos).`, { duration: 6000 });
}

export interface WaTarget {
  phone: string;
  name: string;
  body: string;
  context: string;
  orderId?: string | null;
  orderCode?: string | null;
  washId?: string | null;
  hold?: boolean;
  /** aviso automático por evento (respeta la franja opcional de Ajustes) */
  auto?: boolean;
}

/** Encola un mensaje (omite los campos vacíos: Firebase convierte undefined en null). */
export async function enqueueWhatsAppFull(t: WaTarget) {
  return queueWhatsApp({
    to: t.phone,
    name: t.name.slice(0, 120),
    body: t.body.trim(),
    context: t.context.slice(0, 40),
    ...(t.orderId ? { orderId: t.orderId } : {}),
    ...(t.orderCode ? { orderCode: t.orderCode } : {}),
    ...(t.washId ? { washId: t.washId } : {}),
    ...(t.hold ? { hold: true } : {}),
    ...(t.auto ? { auto: true } : {}),
  });
}

export async function enqueueWhatsApp(t: WaTarget): Promise<string> {
  const r = await queueWhatsApp({
    to: t.phone,
    name: t.name.slice(0, 120),
    body: t.body.trim(),
    context: t.context.slice(0, 40),
    ...(t.orderId ? { orderId: t.orderId } : {}),
    ...(t.orderCode ? { orderCode: t.orderCode } : {}),
    ...(t.washId ? { washId: t.washId } : {}),
    ...(t.hold ? { hold: true } : {}),
  });
  return r.id;
}

/**
 * Avisos automáticos por evento (Ajustes > WhatsApp): si el aviso está activo y el envío automático está
 * disponible, lo encola y devuelve true. Si no, devuelve false y quien llama abre el compositor como siempre.
 */
export function useWaAutoSend() {
  const { settings, availability } = useWaAuto();
  const events = settings.autoEvents;
  const ready = settings.waAuto && availability === "ready";
  return useCallback(async (event: WaAutoEvent, t: WaTarget): Promise<boolean> => {
    if (!ready || !events[event] || !t.phone || !t.body.trim()) return false;
    try {
      const r = await enqueueWhatsAppFull({ ...t, auto: true });
      if (r.scheduledFor) toastScheduled(t.name, r.scheduledFor);
      else if (r.id) trackOutbox(r.id, t.name);
      return true;
    } catch (err) {
      toast.error(`${errorMessage(err)} Puede enviarlo a mano.`);
      return false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, JSON.stringify(events)]);
}
