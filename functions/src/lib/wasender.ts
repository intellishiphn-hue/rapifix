import { randomUUID } from "node:crypto";
import { logger } from "firebase-functions/v2";
import { defineSecret } from "firebase-functions/params";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import {
  applyFollowUpAction, appointmentReminderVars, catalogCol, cleanAppointmentText, col, companyCol, DEFAULT_TEMPLATES, followUpEventText,
  followUpQueryStart, followUpsDue, historyLinkState, historyPath, hnDayKey, inWaAutoWindow, mainServiceOf, nextDayKey, opsCol, orderCol,
  outboxProvider, plateLabel, quoteCol, renderTemplate, toWaSenderNumber, waCol, waDailyAutoDue, waEligible, waExpired, wasenderAfterFailure,
  wasenderGetStatus, wasenderLockBusy, wasenderSendText, wasenderSpacingMs, wasenderWaitMs, WASENDER_MAX_ATTEMPTS, formatMoney, waPending,
  type HistoryLink, type OrderFollowUp, type WaAutoSettings, type WaOutboxStatus, type WaSenderSessionState,
} from "@rapifix/shared";
import { db } from "./admin";
import { enqueueOutbox, mirrorStatus, ts, waOutboxRef } from "./waAuto";

/** API key de la sesión de WaSender. Solo en Secret Manager: `npx firebase functions:secrets:set WASENDER_API_KEY`. */
export const WASENDER_API_KEY = defineSecret("WASENDER_API_KEY");
/** Secreto del webhook (opcional), el mismo que se escribe en WaSender. */
export const WASENDER_WEBHOOK_SECRET = defineSecret("WASENDER_WEBHOOK_SECRET");

/** Lease y espaciado (solo servidor: tenants/{tid}/private/wasender, cerrado por las reglas). */
const lockRef = (tid: string) => db.doc(`${catalogCol.privateConfig(tid)}/wasender`);
/** Estado visible en el panel (waStatus/wasender). */
export const cloudStatusRef = (tid: string) => db.doc(`${waCol.status(tid)}/wasender`);

const msOf = (v: unknown): number => (v instanceof Timestamp ? v.toMillis() : typeof v === "number" ? v : 0);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Clave del secreto (vacía si no está configurado; nunca se registra en logs). */
export function wasenderKey(): string {
  try {
    return WASENDER_API_KEY.value().trim();
  } catch {
    return "";
  }
}

export async function setCloudStatus(tid: string, state: WaSenderSessionState, extra: Record<string, unknown> = {}) {
  await cloudStatusRef(tid).set({ state, checkedAt: FieldValue.serverTimestamp(), ...extra }, { merge: true });
}

type Row = {
  id: string;
  status: WaOutboxStatus;
  provider?: string;
  to: string;
  body: string;
  attempts?: number;
  auto?: boolean;
  expiresAt: Timestamp;
  nextAttemptAt?: Timestamp;
  leaseUntil?: Timestamp | null;
};

/** Cancela los vencidos y devuelve el siguiente mensaje de WaSender listo para salir. */
async function nextEligible(tid: string, nowMs: number, settings: WaAutoSettings): Promise<Row | null> {
  const snap = await db.collection(waCol.outbox(tid)).where("status", "in", ["queued", "sending"]).limit(80).get();
  const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Row, "id">) })).filter((r) => outboxProvider(r) === "wasender");
  const expired = rows.filter((r) => waPending(r, nowMs) && waExpired(r, nowMs));
  await Promise.all(expired.map((r) => db.runTransaction(async (tx) => {
    const cur = await tx.get(waOutboxRef(tid, r.id));
    const d = cur.data() as Row | undefined;
    if (!d || !waPending(d, nowMs) || !waExpired(d, nowMs)) return;
    const error = "Venció sin enviarse (fuera de horario o el servicio no respondió a tiempo)";
    tx.update(cur.ref, { status: "cancelled", error, leaseUntil: null });
    mirrorStatus(tx, tid, r.id, "cancelled", error);
  })));
  // Sin límite de horario. Solo si el taller activó la franja opcional, un aviso automático (por ejemplo un
  // reintento) espera a que se abra; los mensajes de un clic salen siempre.
  const inWindow = !settings.autoHoursOnly || inWaAutoWindow(nowMs, settings.autoFromHour, settings.autoToHour);
  return rows
    .filter((r) => waEligible(r, nowMs) && (inWindow || r.auto !== true))
    .sort((a, b) => msOf(a.nextAttemptAt) - msOf(b.nextAttemptAt))[0] ?? null;
}

/**
 * Envía la cola de WaSender de un taller, de a un mensaje, con un permiso (lease) en Firestore para que
 * nunca haya dos envíos en paralelo, y una pausa de 6 a 10 s entre mensajes. No empieza un envío nuevo
 * después de `budgetMs`. Devuelve cuántos salieron.
 */
export async function drainWaSender(tid: string, apiKey: string, budgetMs: number, settings: WaAutoSettings): Promise<{ sent: number; reason?: string }> {
  if (!apiKey) return { sent: 0, reason: "sin_clave" };
  const start = Date.now();
  const deadline = start + budgetMs;
  const owner = randomUUID();
  const lock = lockRef(tid);
  const got = await db.runTransaction(async (tx) => {
    const s = await tx.get(lock);
    const nowMs = Date.now();
    if (wasenderLockBusy(msOf(s.get("leaseUntil")), nowMs)) return false;
    // El permiso cubre el tiempo de la tanda más la última espera y el último envío.
    tx.set(lock, { leaseUntil: ts(deadline + 45_000), owner }, { merge: true });
    return true;
  });
  if (!got) return { sent: 0, reason: "ocupado" };

  let sent = 0;
  try {
    while (Date.now() < deadline) {
      const nowMs = Date.now();
      const next = await nextEligible(tid, nowMs, settings);
      if (!next) break;
      const wait = wasenderWaitMs(msOf((await lock.get()).get("nextAllowedAt")), Date.now());
      if (Date.now() + wait > deadline) break;
      if (wait) await sleep(wait);

      // Tomar el mensaje (puede haber cambiado: cancelado desde el panel, etc.)
      const claimed = await db.runTransaction(async (tx) => {
        const cur = await tx.get(waOutboxRef(tid, next.id));
        const d = cur.data() as Row | undefined;
        const t = Date.now();
        if (!d || outboxProvider(d) !== "wasender" || !waEligible(d, t)) return null;
        const attempts = Number(d.attempts ?? 0) + 1;
        const to = toWaSenderNumber(d.to);
        if (!to || attempts > WASENDER_MAX_ATTEMPTS) {
          const error = to ? "No se pudo confirmar el envío después de 3 intentos" : "Número de WhatsApp no válido";
          tx.update(cur.ref, { status: "failed", error, leaseUntil: null });
          mirrorStatus(tx, tid, cur.id, "failed", error);
          return null;
        }
        tx.update(cur.ref, { status: "sending", attempts, leaseUntil: ts(t + 90_000) });
        mirrorStatus(tx, tid, cur.id, "sending");
        return { to, body: d.body, attempts };
      });
      if (!claimed) continue;

      const r = await wasenderSendText({ apiKey, to: claimed.to, text: claimed.body });
      const t = Date.now();
      const ref = waOutboxRef(tid, next.id);
      if (r.ok) {
        const batch = db.batch();
        batch.update(ref, { status: "sent", sentAt: FieldValue.serverTimestamp(), error: null, leaseUntil: null, waMessageId: r.msgId, delivery: "sent" });
        mirrorStatus(batch, tid, next.id, "sent");
        batch.set(lock, { nextAllowedAt: ts(t + wasenderSpacingMs()), lastSentAt: ts(t) }, { merge: true });
        batch.set(cloudStatusRef(tid), { state: "connected", lastSentAt: FieldValue.serverTimestamp(), lastError: null }, { merge: true });
        await batch.commit();
        sent++;
        continue;
      }
      const d = wasenderAfterFailure(claimed.attempts, t, r.httpStatus, r.retryAfterMs);
      // Último intento de un error temporal: el motivo ya no dice "se reintenta solo"
      const error = d.status === "failed" && r.error.includes("Se reintenta solo")
        ? `${r.error.replace(" Se reintenta solo.", "")} No salió después de ${claimed.attempts} intentos.`
        : r.error;
      const batch = db.batch();
      batch.update(ref, { status: d.status, error, leaseUntil: null, nextAttemptAt: ts(d.nextAttemptAt) });
      mirrorStatus(batch, tid, next.id, d.status, error);
      batch.set(lock, { nextAllowedAt: ts(t + Math.max(wasenderSpacingMs(), d.pauseMs)) }, { merge: true });
      if (r.httpStatus === 401 || r.httpStatus === 403) batch.set(cloudStatusRef(tid), { state: "bad_key", checkedAt: FieldValue.serverTimestamp(), lastError: r.error }, { merge: true });
      else batch.set(cloudStatusRef(tid), { lastError: r.error }, { merge: true });
      await batch.commit();
      logger.warn("WaSender: no se pudo enviar", { tid, id: next.id, httpStatus: r.httpStatus, status: d.status });
      if (d.stop) break;
    }
  } finally {
    // Soltar el permiso solo si sigue siendo nuestro
    await db.runTransaction(async (tx) => {
      const s = await tx.get(lock);
      if (s.get("owner") === owner) tx.set(lock, { leaseUntil: ts(Date.now()) }, { merge: true });
    }).catch(() => undefined);
  }
  return { sent };
}

/** Consulta GET /api/status y guarda el resultado (sin la clave). */
export async function checkWaSenderStatus(tid: string, apiKey: string) {
  const r = await wasenderGetStatus({ apiKey });
  await setCloudStatus(tid, r.state, { raw: r.raw, httpStatus: r.httpStatus });
  return r;
}

// ---------------------------------------------------------------------------
// Avisos automáticos del día: recordatorio de cita (el día anterior) y seguimiento post-servicio
// ---------------------------------------------------------------------------

const SYSTEM = { uid: "system", name: "WhatsApp automático" };

async function publicOrigin(tid: string): Promise<string> {
  const domain = String((await db.doc(`${col.settings(tid)}/general`).get()).get("customDomain") ?? "").trim().toLowerCase();
  return domain ? `https://${domain}` : `https://${process.env.GCLOUD_PROJECT}.web.app`;
}

async function templateBodies(tid: string): Promise<(key: string) => string> {
  const bodies = ((await db.doc(`${col.settings(tid)}/templates`).get()).get("bodies") ?? {}) as Record<string, string>;
  return (key) => (bodies[key]?.trim() ? bodies[key]! : DEFAULT_TEMPLATES.find((t) => t.key === key)?.body ?? "");
}

/**
 * Una vez al día (desde las 8:00 a.m. de Honduras) genera los avisos que el taller activó.
 * Cada aviso es para UN cliente por un evento suyo (su cita de mañana, su orden entregada ayer).
 */
export async function runDailyAuto(tid: string, settings: WaAutoSettings): Promise<{ reminders: number; followUps: number } | null> {
  if (settings.provider === "manual" || (!settings.autoEvents.appointmentReminder && !settings.autoEvents.followUp)) return null;
  const nowMs = Date.now();
  const today = hnDayKey(nowMs);
  const lock = lockRef(tid);
  const due = await db.runTransaction(async (tx) => {
    const s = await tx.get(lock);
    if (!waDailyAutoDue(nowMs, s.get("autoDay") as string | undefined)) return false;
    tx.set(lock, { autoDay: today }, { merge: true });
    return true;
  });
  if (!due) return null;

  const general = (await db.doc(`${col.settings(tid)}/general`).get()).data() ?? {};
  const taller = String(general.name ?? "") || "RAPIFIX";
  const body = await templateBodies(tid);
  let reminders = 0;
  let followUps = 0;

  if (settings.autoEvents.appointmentReminder) {
    const day = nextDayKey(today);
    const snap = await db.collection(opsCol.appointments(tid)).where("dayKey", "==", day).limit(100).get();
    for (const a of snap.docs) {
      const d = a.data();
      if (!["scheduled", "confirmed"].includes(String(d.status)) || d.reminderSentAt || !toWaSenderNumber(d.phone)) continue;
      const text = cleanAppointmentText(renderTemplate(body("cita_recordatorio"), appointmentReminderVars({
        customerName: String(d.customerName ?? ""), startMs: msOf(d.start), vehicleLabel: String(d.vehicleLabel ?? ""), plate: String(d.plate ?? ""),
      }, taller)));
      try {
        const q = await enqueueOutbox(tid, settings, {
          to: toWaSenderNumber(d.phone), name: String(d.customerName ?? ""), body: text, context: "cita",
          orderId: d.workOrderId ?? null, orderCode: d.workOrderCode ?? null, createdBy: SYSTEM.uid, createdByName: SYSTEM.name, auto: true,
        });
        if (!q.duplicate) {
          await a.ref.update({ reminderSentAt: FieldValue.serverTimestamp(), reminderSentVia: "auto", updatedAt: FieldValue.serverTimestamp(), updatedBy: SYSTEM.uid });
          reminders++;
        }
      } catch (err) {
        logger.warn("Recordatorio automático no encolado", { tid, appointmentId: a.id, err: String(err) });
        break; // límite diario u otro problema: no insistir
      }
    }
  }

  if (settings.autoEvents.followUp) {
    const since = followUpQueryStart(today);
    const [y, m, dd] = since.split("-").map(Number);
    const sinceTs = Timestamp.fromMillis(Date.UTC(y!, m! - 1, dd!) + 6 * 3_600_000);
    const snap = await db.collection(orderCol.workOrders(tid)).where("deliveredAt", ">=", sinceTs).limit(300).get();
    const orders = snap.docs.map((o) => ({ id: o.id, ...(o.data() as { status: string; deliveredAt?: Timestamp; followUp?: OrderFollowUp | null }) }));
    // Solo los de HOY y pendientes: no se mandan seguimientos atrasados al activar la opción.
    const rows = followUpsDue(orders, today).filter((r) => !r.overdue && r.followUp.status === "pending");
    const tpl = body("seguimiento");
    const needs = (v: string) => new RegExp(`\\{\\{\\s*${v}\\s*\\}\\}`).test(tpl);
    const origin = needs("link") || needs("historial") ? await publicOrigin(tid) : "";
    for (const row of rows) {
      const o = row.order as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      const phone = toWaSenderNumber(o.customer?.whatsapp || o.customer?.phone);
      if (!phone) continue;
      let historial = "";
      if (needs("historial")) {
        const hRef = o.companyId ? db.doc(`${companyCol.companies(tid)}/${o.companyId}`) : db.doc(`${col.customers(tid)}/${o.customerId}`);
        const link = (await hRef.get()).get("history") as HistoryLink | undefined;
        if (historyLinkState(link) === "active" && link?.token) historial = `${origin}${historyPath(link.token)}`;
      }
      let servicio = "";
      if (needs("servicio") && o.activeQuoteId) {
        servicio = mainServiceOf((await db.doc(`${quoteCol.quotes(tid)}/${o.activeQuoteId}`).get()).get("items"));
      }
      const fullName = String(o.customer?.fullName ?? "");
      const text = renderTemplate(tpl, {
        cliente: fullName.split(" ")[0] || fullName,
        vehiculo: `${o.vehicle?.make ?? ""} ${o.vehicle?.model ?? ""} ${o.vehicle?.year ?? ""}`.replace(/\s+/g, " ").trim(),
        placa: plateLabel(o.vehicle?.plate),
        orden: String(o.code ?? ""),
        total: formatMoney(Number(o.totals?.total ?? 0)),
        taller,
        link: origin && o.portalToken ? `${origin}/orden/${o.portalToken}` : "",
        historial,
        servicio,
      });
      try {
        const q = await enqueueOutbox(tid, settings, {
          to: phone, name: fullName, body: text, context: "seguimiento", orderId: o.id, orderCode: o.code ?? null,
          createdBy: SYSTEM.uid, createdByName: SYSTEM.name, auto: true,
        });
        if (q.duplicate) continue;
        const orderRef = db.doc(`${orderCol.workOrders(tid)}/${String(o.id)}`);
        await db.runTransaction(async (tx) => {
          const cur = await tx.get(orderRef);
          const stored = (cur.get("followUp") as OrderFollowUp | undefined) ?? { dueDay: row.followUp.dueDay, status: "pending", open: true };
          if (stored.status !== "pending") return;
          const input = { orderId: o.id, action: "sent" as const, via: "auto" as const };
          const now = FieldValue.serverTimestamp();
          tx.update(orderRef, { followUp: { ...stored, ...applyFollowUpAction(stored, input, SYSTEM), ...(row.followUp.virtual ? { createdAt: now } : {}), sentAt: now } });
          tx.set(orderRef.collection("events").doc(), {
            type: "note", text: followUpEventText(input, SYSTEM.name), visibleToCustomer: false, channels: [], fromStatus: null, toStatus: null,
            actorId: SYSTEM.uid, actorName: SYSTEM.name, at: now,
          });
        });
        followUps++;
      } catch (err) {
        logger.warn("Seguimiento automático no encolado", { tid, orderId: o.id, err: String(err) });
        break;
      }
    }
  }
  if (reminders || followUps) logger.info("Avisos automáticos del día", { tid, reminders, followUps });
  return { reminders, followUps };
}
