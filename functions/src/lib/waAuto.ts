import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { FieldValue, Timestamp, type DocumentReference } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import {
  catalogCol, col, hnDayKey, opsCol, waAutoSettings, waCol, waDailyNext, waDedupeText, waIsDuplicate, waSenderSendAt, waTtlMs, WA_DEDUPE_MS,
  type WaAutoSettings,
} from "@rapifix/shared";
import { db } from "./admin";

export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

/** Clave de conexión del worker: se muestra una sola vez; en la base solo queda su hash. */
export const newWorkerToken = () => `rfw_${randomBytes(32).toString("base64url")}`;

/** Comparación en tiempo constante de dos hashes en hexadecimal. */
export function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}

export const waPrivateRef = (tid: string) => db.doc(`${catalogCol.privateConfig(tid)}/whatsapp`);
export const waStatusRef = (tid: string) => db.doc(`${waCol.status(tid)}/current`);
export const waCounterRef = (tid: string) => db.doc(`${waCol.status(tid)}/counter`);
export const waOutboxRef = (tid: string, id: string) => db.doc(`${waCol.outbox(tid)}/${id}`);
export const waMessageRef = (tid: string, id: string) => db.doc(`${opsCol.messages(tid)}/${id}`);

export async function loadWaSettings(tid: string): Promise<WaAutoSettings> {
  const snap = await db.doc(`${col.settings(tid)}/whatsapp`).get();
  return waAutoSettings(snap.data() as Parameters<typeof waAutoSettings>[0]);
}

type Writer = { set: (ref: DocumentReference, data: Record<string, unknown>, opts: { merge: true }) => unknown };

/** Refleja el estado del envío en el historial (messages/{id} tiene el mismo id que la cola). */
export function mirrorStatus(w: Writer, tid: string, id: string, status: string, error: string | null = null) {
  w.set(waMessageRef(tid, id), { status, error }, { merge: true });
}

export const ts = (ms: number) => Timestamp.fromMillis(ms);
export const now = () => FieldValue.serverTimestamp();

// ---------------------------------------------------------------------------
// Encolar (lo usan queueWhatsApp y los avisos automáticos del servidor)
// ---------------------------------------------------------------------------

export interface EnqueueInput {
  to: string;
  name: string;
  body: string;
  context: string;
  orderId?: string | null;
  orderCode?: string | null;
  washId?: string | null;
  hold?: boolean;
  createdBy: string;
  createdByName: string;
  /** lo generó el sistema (recordatorio, seguimiento) */
  auto?: boolean;
}

/**
 * Pone un mensaje en la cola (tenants/{tid}/waOutbox) y su copia en el historial (messages, mismo id),
 * con anti-duplicados (mismo texto al mismo número en 1 minuto) y límite diario.
 * Sale en cuanto se encola, a cualquier hora. Solo los avisos AUTOMÁTICOS (`auto`) respetan la franja opcional
 * "Solo enviar automáticos entre X y Y" de Ajustes (apagada por defecto).
 */
export async function enqueueOutbox(tid: string, settings: WaAutoSettings, input: EnqueueInput): Promise<{ id: string; duplicate: boolean; scheduledFor: number | null }> {
  const provider = settings.provider === "wasender" ? "wasender" : "openwa";
  const nowMs = Date.now();
  const plan = provider === "wasender"
    ? waSenderSendAt(nowMs, { auto: input.auto === true, hoursOnly: settings.autoHoursOnly, from: settings.autoFromHour, to: settings.autoToHour })
    : { sendAt: nowMs, scheduled: false };
  const outRef = db.collection(waCol.outbox(tid)).doc();
  const dedupeRef = db.doc(`${waCol.dedupe(tid)}/${sha256(waDedupeText(input.to, input.body)).slice(0, 40)}`);
  const counterRef = waCounterRef(tid);
  const context = (input.context || "mensaje").slice(0, 40);
  return db.runTransaction(async (tx) => {
    const [dupe, counter] = await Promise.all([tx.get(dedupeRef), tx.get(counterRef)]);
    if (waIsDuplicate((dupe.get("at") as Timestamp | undefined)?.toMillis(), nowMs)) {
      return { id: String(dupe.get("outboxId") ?? ""), duplicate: true, scheduledFor: null };
    }
    const count = waDailyNext(counter.data(), hnDayKey(nowMs), settings.dailyLimit);
    if (count === null) {
      throw new HttpsError("resource-exhausted", `Se llegó al límite de ${settings.dailyLimit} mensajes automáticos por hoy. Use el envío manual.`);
    }
    const base = {
      to: input.to,
      name: input.name.slice(0, 120),
      body: input.body,
      context,
      orderId: input.orderId ?? null,
      orderCode: input.orderCode ?? null,
      createdBy: input.createdBy,
      createdByName: input.createdByName.slice(0, 120),
    };
    tx.set(outRef, {
      ...base,
      washId: input.washId ?? null,
      provider,
      auto: input.auto === true,
      status: "queued",
      attempts: 0,
      error: null,
      waMessageId: null,
      delivery: null,
      createdAt: FieldValue.serverTimestamp(),
      sentAt: null,
      nextAttemptAt: ts(plan.sendAt),
      leaseUntil: null,
      expiresAt: ts(plan.sendAt + waTtlMs(context, input.hold === true)),
    });
    tx.set(waMessageRef(tid, outRef.id), { ...base, mode: "auto", provider, status: "queued", error: null, at: FieldValue.serverTimestamp() });
    tx.set(dedupeRef, { at: ts(nowMs), outboxId: outRef.id, expireAt: ts(nowMs + WA_DEDUPE_MS * 10) });
    tx.set(counterRef, { day: hnDayKey(nowMs), count, updatedAt: FieldValue.serverTimestamp() });
    return { id: outRef.id, duplicate: false, scheduledFor: plan.scheduled ? plan.sendAt : null };
  });
}
