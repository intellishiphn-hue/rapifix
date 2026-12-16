import { timingSafeEqual } from "node:crypto";
import { logger } from "firebase-functions/v2";
import { HttpsError, onCall, onRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { z } from "zod";
import { col, opsCol, toWaSenderNumber, waCol, waDeliveryNewer, wasenderReceipts, type WaDelivery, type WaSenderStatusDoc } from "@rapifix/shared";
import { db } from "../lib/admin";
import { actorName } from "../lib/actors";
import { parseInput, requireRole } from "../lib/guards";
import { REGION, TENANT_ID } from "../lib/params";
import { rateLimit } from "../lib/rateLimit";
import { enqueueOutbox, loadWaSettings } from "../lib/waAuto";
import {
  checkWaSenderStatus, cloudStatusRef, drainWaSender, runDailyAuto, wasenderKey, WASENDER_API_KEY, WASENDER_WEBHOOK_SECRET,
} from "../lib/wasender";

const msOf = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : 0);
/** Si la sesión estaba caída o con la clave rechazada, se vuelve a consultar cada 30 minutos. */
const RECHECK_MS = 30 * 60_000;

/**
 * Cada minuto: genera los avisos automáticos del día (una vez, desde las 8:00 a.m.) y, con WaSender,
 * envía lo que quedó en cola (reintentos, mensajes que esperaban turno) con espaciado y reintentos. Sin mensajes en cola cuesta 2 lecturas.
 */
export const wasenderTick = onSchedule(
  { region: REGION, schedule: "every 1 minutes", timeZone: "America/Tegucigalpa", secrets: [WASENDER_API_KEY], timeoutSeconds: 120, memory: "256MiB", retryCount: 0, maxInstances: 1 },
  async () => {
    const tenants = await db.collection(col.tenants).listDocuments();
    const budget = Math.max(10_000, Math.floor(50_000 / Math.max(1, tenants.length)));
    for (const t of tenants) {
      const tid = t.id;
      try {
        const settings = await loadWaSettings(tid);
        if (settings.provider === "manual") continue;
        await runDailyAuto(tid, settings);
        if (settings.provider !== "wasender") continue;
        const key = wasenderKey();
        if (!key) continue;
        const cloud = (await cloudStatusRef(tid).get()).data() as WaSenderStatusDoc | undefined;
        if (cloud?.state && cloud.state !== "connected" && Date.now() - msOf(cloud.checkedAt) > RECHECK_MS) await checkWaSenderStatus(tid, key);
        await drainWaSender(tid, key, budget, settings);
      } catch (err) {
        logger.error("wasenderTick: error", { tid, err: String(err) });
      }
    }
  },
);

const adminSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }),
  z.object({ action: z.literal("test"), to: z.string().trim().min(5, "Escriba el número").max(25) }),
]);

/**
 * Ajustes > WhatsApp (solo administración): "Probar conexión" (GET /api/status, devuelve solo el estado,
 * nunca la clave) y "Enviar mensaje de prueba" a un número que escribe el administrador.
 */
export const wasenderAdmin = onCall({ region: REGION, secrets: [WASENDER_API_KEY], timeoutSeconds: 60 }, async (request) => {
  const caller = requireRole(request, ["admin"]);
  const input = parseInput(adminSchema, request.data);
  const key = wasenderKey();
  if (!key) throw new HttpsError("failed-precondition", "Falta guardar la clave de WaSender en el servidor (secreto WASENDER_API_KEY). Vea docs/WHATSAPP-WASENDER.md.");
  if (input.action === "status") {
    await rateLimit("wasenderStatus", [caller.uid], 20, 600);
    const r = await checkWaSenderStatus(caller.tid, key);
    return { state: r.state, raw: r.raw };
  }
  await rateLimit("wasenderTest", [caller.uid], 5, 600);
  const to = toWaSenderNumber(input.to);
  if (!to) throw new HttpsError("invalid-argument", "El número no es válido. Escriba 8 dígitos (Honduras) o el número con +código.");
  const settings = await loadWaSettings(caller.tid);
  const name = await actorName(caller.uid, caller.email);
  const general = (await db.doc(`${col.settings(caller.tid)}/general`).get()).get("name") || "RAPIFIX";
  const body = `Mensaje de prueba de ${general}. Si le llegó, el envío por WaSender funciona. (${new Intl.DateTimeFormat("es-HN", { timeZone: "America/Tegucigalpa", dateStyle: "medium", timeStyle: "short" }).format(Date.now())})`;
  const q = await enqueueOutbox(caller.tid, { ...settings, provider: "wasender" }, {
    to, name: "Prueba", body, context: "prueba", createdBy: caller.uid, createdByName: name,
  });
  await drainWaSender(caller.tid, key, 15_000, settings);
  const m = (await db.doc(`${waCol.outbox(caller.tid)}/${q.id}`).get()).data();
  return { id: q.id, status: String(m?.status ?? "queued"), error: (m?.error as string | null) ?? null };
});

/** Comparación en tiempo constante de dos textos. */
function safeEqualText(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Webhook OPCIONAL de WaSender (estados de entrega). La firma (X-Webhook-Signature) debe ser igual al secreto
 * WASENDER_WEBHOOK_SECRET. Guarda el evento crudo (14 días) y, si encuentra un msgId conocido, marca
 * Entregado / Leído en la cola. Si no entiende el evento, solo lo registra: nunca rompe.
 * Necesita acceso público en Cloud Run (lo llama WaSender sin sesión de Firebase).
 */
export const wasenderWebhook = onRequest({ region: REGION, cors: false, maxInstances: 2, secrets: [WASENDER_WEBHOOK_SECRET] }, async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.status(405).json({ error: "Método no permitido" });
    return;
  }
  let secret = "";
  try {
    secret = WASENDER_WEBHOOK_SECRET.value().trim();
  } catch {
    secret = "";
  }
  const ip = String(req.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || req.ip || "sin-ip";
  if (!secret || !safeEqualText(String(req.get("x-webhook-signature") ?? ""), secret)) {
    try {
      await rateLimit("wasenderHookBad", [ip], 20, 600);
    } catch {
      res.status(429).json({ error: "Demasiados intentos" });
      return;
    }
    res.status(401).json({ error: "Firma no válida" });
    return;
  }
  const tid = TENANT_ID.value();
  const payload = req.body && typeof req.body === "object" ? req.body : {};
  try {
    const { event, items } = wasenderReceipts(payload);
    const raw = JSON.stringify(payload).slice(0, 8000);
    await db.collection(`tenants/${tid}/waEvents`).add({
      event, raw, matched: 0, at: FieldValue.serverTimestamp(), expireAt: Timestamp.fromMillis(Date.now() + 14 * 86_400_000),
    }).then(async (evRef) => {
      let matched = 0;
      for (const it of items.slice(0, 20)) {
        const snap = await db.collection(waCol.outbox(tid)).where("waMessageId", "==", it.msgId).limit(1).get();
        const doc = snap.docs[0];
        if (!doc) continue;
        const current = (doc.get("delivery") as WaDelivery | null | undefined) ?? null;
        if (!waDeliveryNewer(current, it.delivery)) continue;
        const batch = db.batch();
        batch.update(doc.ref, { delivery: it.delivery, deliveryAt: FieldValue.serverTimestamp() });
        batch.set(db.doc(`${opsCol.messages(tid)}/${doc.id}`), { delivery: it.delivery }, { merge: true });
        await batch.commit();
        matched++;
      }
      if (matched) await evRef.update({ matched });
    });
    res.json({ ok: true });
  } catch (err) {
    logger.error("wasenderWebhook: error", { err: String(err) });
    // 200 igual: el evento es informativo y no queremos reintentos en bucle
    res.json({ ok: true });
  }
});
