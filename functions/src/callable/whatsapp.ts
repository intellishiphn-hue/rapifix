import { HttpsError, onCall } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import { FieldValue } from "firebase-admin/firestore";
import {
  isValidE164, normalizePhone, queueWhatsAppSchema, ROLES, waAvailability, waChatId, waCol, waOutboxIdSchema, waTtlMs,
  WA_PER_MINUTE, type WaOutboxStatus, type WaStatusDoc,
} from "@rapifix/shared";
import { db } from "../lib/admin";
import { actorName } from "../lib/actors";
import { parseInput, requireRole } from "../lib/guards";
import { REGION } from "../lib/params";
import { rateLimit } from "../lib/rateLimit";
import { enqueueOutbox, loadWaSettings, mirrorStatus, newWorkerToken, sha256, ts, waOutboxRef, waPrivateRef, waStatusRef } from "../lib/waAuto";
import { drainWaSender, wasenderKey, WASENDER_API_KEY } from "../lib/wasender";

/** Quienes ven el historial de WhatsApp (igual que la lectura de messages en las reglas). */
const DESK = ["admin", "manager", "reception", "seller"] as const;

/**
 * Pone un mensaje en la cola de WhatsApp automático.
 * - OpenWA: lo manda la computadora del taller (tools/wa-worker + OpenWA).
 * - WaSender: lo manda el servidor por la API a cualquier hora, en esta misma llamada (unos segundos). Si hay otro
 *   envío en curso sale en esa tanda o con wasenderTick (cada minuto). Solo los avisos automáticos (`auto`) respetan
 *   la franja opcional de Ajustes.
 * Si el automático no está disponible, el panel usa el envío manual.
 */
export const queueWhatsApp = onCall({ region: REGION, secrets: [WASENDER_API_KEY], timeoutSeconds: 60 }, async (request) => {
  const caller = requireRole(request, ROLES);
  const input = parseInput(queueWhatsAppSchema, request.data);
  const to = normalizePhone(input.to);
  if (!isValidE164(to) || !waChatId(to)) throw new HttpsError("invalid-argument", "El número de WhatsApp no es válido.");

  const settings = await loadWaSettings(caller.tid);
  if (!settings.waAuto) throw new HttpsError("failed-precondition", "El WhatsApp automático está apagado. Use el envío manual.");
  const cloud = settings.provider === "wasender";
  if (cloud && !wasenderKey()) {
    throw new HttpsError("failed-precondition", "El mensaje automático no está configurado en el servidor (falta la clave). Use el envío manual.");
  }
  const hold = input.hold === true;
  if (!cloud && !hold) {
    const status = (await waStatusRef(caller.tid).get()).data() as WaStatusDoc | undefined;
    if (waAvailability(settings, status, Date.now()) !== "ready") {
      throw new HttpsError("failed-precondition", "WhatsApp automático no disponible: la computadora del taller está apagada o WhatsApp está desconectado.");
    }
  }
  await rateLimit("waQueue", [caller.tid], WA_PER_MINUTE, 60);

  const name = await actorName(caller.uid, caller.email);
  const result = await enqueueOutbox(caller.tid, settings, {
    to,
    name: input.name,
    body: input.body,
    context: input.context || "mensaje",
    orderId: input.orderId ?? null,
    orderCode: input.orderCode ?? null,
    washId: input.washId ?? null,
    hold,
    auto: input.auto === true,
    createdBy: caller.uid,
    createdByName: name,
  });
  // WaSender: intentar ahora mismo. Si otro envío está en curso, sale en esa tanda o en el próximo minuto.
  if (cloud && !result.duplicate && result.scheduledFor === null) {
    await drainWaSender(caller.tid, wasenderKey(), 15_000, settings).catch((err) => logger.error("queueWhatsApp: envío inmediato falló", { err: String(err) }));
  }
  return { ...result, provider: settings.provider };
});

async function changeOutbox(tid: string, id: string, uid: string, desk: boolean, from: WaOutboxStatus[], apply: (nowMs: number, context: string) => Record<string, unknown>, status: WaOutboxStatus) {
  const ref = waOutboxRef(tid, id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "No se encontró el mensaje.");
    if (!desk && snap.get("createdBy") !== uid) throw new HttpsError("permission-denied", "No tiene permiso para realizar esta acción.");
    if (!from.includes(snap.get("status") as WaOutboxStatus)) throw new HttpsError("failed-precondition", "El mensaje ya cambió de estado. Actualice la página.");
    const patch = apply(Date.now(), String(snap.get("context") ?? ""));
    tx.update(ref, { ...patch, status });
    mirrorStatus(tx, tid, id, status, (patch.error as string | null | undefined) ?? null);
  });
  return { ok: true };
}

/** Vuelve a poner en cola un mensaje que falló o se canceló. */
export const retryWhatsApp = onCall({ region: REGION, secrets: [WASENDER_API_KEY], timeoutSeconds: 60 }, async (request) => {
  const caller = requireRole(request, DESK);
  const { id } = parseInput(waOutboxIdSchema, request.data);
  const settings = await loadWaSettings(caller.tid);
  if (!settings.waAuto) throw new HttpsError("failed-precondition", "El WhatsApp automático está apagado.");
  await rateLimit("waQueue", [caller.tid], WA_PER_MINUTE, 60);
  // Se reintenta con el proveedor activo ahora (si el taller cambió de OpenWA a WaSender, sale por WaSender).
  const provider = settings.provider === "wasender" ? "wasender" : "openwa";
  // "Reintentar" lo toca una persona: sale ya, a cualquier hora.
  const res = await changeOutbox(caller.tid, id, caller.uid, true, ["failed", "cancelled"], (nowMs, context) => ({
    provider, auto: false, attempts: 0, error: null, leaseUntil: null, nextAttemptAt: ts(nowMs), expiresAt: ts(nowMs + waTtlMs(context, true)),
  }), "queued");
  if (provider === "wasender" && wasenderKey()) {
    await drainWaSender(caller.tid, wasenderKey(), 15_000, settings).catch((err) => logger.error("retryWhatsApp: envío inmediato falló", { err: String(err) }));
  }
  return res;
});

/** Cancela un mensaje que todavía no ha salido. */
export const cancelWhatsApp = onCall({ region: REGION }, async (request) => {
  const caller = requireRole(request, ROLES);
  const { id } = parseInput(waOutboxIdSchema, request.data);
  const desk = (DESK as readonly string[]).includes(caller.role);
  return changeOutbox(caller.tid, id, caller.uid, desk, ["queued"], () => ({ error: "Cancelado desde el panel", leaseUntil: null }), "cancelled");
});

/**
 * Genera la clave de conexión para la computadora del taller. Se devuelve UNA sola vez;
 * en la base solo queda su hash (sha256). Generar una nueva invalida la anterior.
 */
export const createWaWorkerToken = onCall({ region: REGION }, async (request) => {
  const caller = requireRole(request, ["admin"]);
  await rateLimit("waToken", [caller.uid], 5, 600);
  const token = newWorkerToken();
  const hash = sha256(token);
  const priv = waPrivateRef(caller.tid);
  const previous = String((await priv.get()).get("tokenHash") ?? "");
  const batch = db.batch();
  if (previous) batch.delete(db.doc(`${waCol.tokens}/${previous}`));
  batch.set(db.doc(`${waCol.tokens}/${hash}`), { tid: caller.tid, createdAt: FieldValue.serverTimestamp(), createdBy: caller.uid });
  batch.set(priv, { tokenHash: hash, tokenCreatedAt: FieldValue.serverTimestamp(), tokenCreatedBy: caller.uid }, { merge: true });
  batch.set(waStatusRef(caller.tid), { hasToken: true, tokenCreatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await batch.commit();
  return { token, url: `https://${REGION}-${process.env.GCLOUD_PROJECT}.cloudfunctions.net/waWorker` };
});

export const revokeWaWorkerToken = onCall({ region: REGION }, async (request) => {
  const caller = requireRole(request, ["admin"]);
  const priv = waPrivateRef(caller.tid);
  const previous = String((await priv.get()).get("tokenHash") ?? "");
  const batch = db.batch();
  if (previous) batch.delete(db.doc(`${waCol.tokens}/${previous}`));
  batch.set(priv, { tokenHash: FieldValue.delete(), tokenRevokedAt: FieldValue.serverTimestamp(), tokenRevokedBy: caller.uid }, { merge: true });
  batch.set(waStatusRef(caller.tid), { hasToken: false, tokenCreatedAt: null }, { merge: true });
  await batch.commit();
  return { ok: true };
});
