/**
 * WhatsApp en la nube con WaSenderAPI (https://www.wasenderapi.com).
 * Reutiliza la misma cola que OpenWA (tenants/{tid}/waOutbox); aquí vive la lógica pura:
 * horario de envío, decisión de reintento, espaciado entre mensajes, cliente HTTP (con fetch inyectable
 * para las pruebas) y lectura defensiva del webhook de estados.
 *
 * Importante: WaSender NO es la API oficial de WhatsApp (funciona con una sesión de WhatsApp Web).
 * La clave (API key) vive solo en Secret Manager (WASENDER_API_KEY) y solo la usa el servidor.
 */
import { isValidE164, normalizePhone } from "./phone";
import { hnDayKey } from "./operations";
import { isPlaceholderPlate } from "./carwash";

// ---------------------------------------------------------------------------
// Horario (opcional, solo para avisos automáticos). Hora de Honduras, UTC-6 sin horario de verano.
// Por decisión del dueño NO se limita por horario: los mensajes salen en cuanto se encolan.
// En Ajustes se puede activar "Solo enviar automáticos entre X y Y" (apagado por defecto); nunca aplica
// a los envíos de un clic que hace una persona.
// ---------------------------------------------------------------------------

const HN_OFFSET_MS = 6 * 3_600_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const WA_AUTO_FROM_DEFAULT = 7;
export const WA_AUTO_TO_DEFAULT = 20;

function hnParts(ms: number) {
  const d = new Date(ms - HN_OFFSET_MS);
  return { minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), dayStartMs: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + HN_OFFSET_MS };
}

/** Horas válidas: 0 ≤ desde < hasta ≤ 24. Si no, se usan las de fábrica (7 a 20). */
export function waAutoWindow(from: unknown, to: unknown): { from: number; to: number } {
  const f = Number(from);
  const t = Number(to);
  return Number.isInteger(f) && Number.isInteger(t) && f >= 0 && t <= 24 && f < t ? { from: f, to: t } : { from: WA_AUTO_FROM_DEFAULT, to: WA_AUTO_TO_DEFAULT };
}

/** ¿Está dentro de la franja [desde, hasta) de hoy? */
export function inWaAutoWindow(ms: number, from: number, to: number): boolean {
  const m = hnParts(ms).minutes;
  return m >= from * 60 && m < to * 60;
}

/** Próximo momento dentro de la franja (el mismo si ya está dentro). */
export function nextWaAutoWindow(ms: number, from: number, to: number): number {
  if (inWaAutoWindow(ms, from, to)) return ms;
  const p = hnParts(ms);
  const todayOpen = p.dayStartMs + from * HOUR;
  return todayOpen > ms ? todayOpen : todayOpen + DAY;
}

/**
 * Cuándo sale un mensaje nuevo de WaSender: ya, salvo que sea un aviso AUTOMÁTICO y el taller haya activado
 * "Solo enviar automáticos entre X y Y" y esté fuera de esa franja (queda programado para el inicio de la franja).
 */
export function waSenderSendAt(
  nowMs: number,
  opts: { auto?: boolean; hoursOnly?: boolean; from?: number; to?: number } = {},
): { sendAt: number; scheduled: boolean } {
  if (!opts.auto || !opts.hoursOnly) return { sendAt: nowMs, scheduled: false };
  const w = waAutoWindow(opts.from, opts.to);
  const sendAt = nextWaAutoWindow(nowMs, w.from, w.to);
  return { sendAt, scheduled: sendAt > nowMs };
}

/** "hoy a las 7:00 a. m.", "mañana a las 7:00 a. m.", "el lunes 21 de diciembre a las 7:00 a. m." */
export function waScheduleLabel(atMs: number, nowMs: number): string {
  const time = new Intl.DateTimeFormat("es-HN", { timeZone: "America/Tegucigalpa", hour: "numeric", minute: "2-digit" }).format(atMs);
  const day = hnDayKey(atMs);
  if (day === hnDayKey(nowMs)) return `hoy a las ${time}`;
  if (day === hnDayKey(nowMs + DAY)) return `mañana a las ${time}`;
  const long = new Intl.DateTimeFormat("es-HN", { timeZone: "America/Tegucigalpa", weekday: "long", day: "numeric", month: "long" }).format(atMs);
  return `el ${long} a las ${time}`;
}

/** Día siguiente "YYYY-MM-DD" (para el recordatorio de cita un día antes). */
export function nextDayKey(dayKey: string): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + 1)).toISOString().slice(0, 10);
}

/** Hora (Honduras) a partir de la cual se generan, una vez al día, los recordatorios y seguimientos. */
export const WA_DAILY_AUTO_HOUR = 8;
export function waDailyAutoDue(nowMs: number, lastRunDay: string | null | undefined): boolean {
  return hnParts(nowMs).minutes >= WA_DAILY_AUTO_HOUR * 60 && lastRunDay !== hnDayKey(nowMs);
}

// ---------------------------------------------------------------------------
// Número de destino
// ---------------------------------------------------------------------------

/** E.164 con "+" para WaSender ("9285-4852" → "+50492854852"). Vacío si no es válido. */
export function toWaSenderNumber(phone: string | null | undefined): string {
  const e164 = normalizePhone(String(phone ?? ""));
  return e164 && isValidE164(e164) ? e164 : "";
}

// ---------------------------------------------------------------------------
// Reintentos y espaciado
// ---------------------------------------------------------------------------

export const WASENDER_MAX_ATTEMPTS = 3;
/** Espera antes del 2.º y 3.er intento en errores temporales (5xx, red). */
export const WASENDER_RETRY_WAIT_MS = [60_000, 5 * 60_000] as const;
/** Espaciado entre mensajes del mismo número: 6 a 10 segundos con variación al azar. */
export const WASENDER_SPACING_MIN_MS = 6_000;
export const WASENDER_SPACING_MAX_MS = 10_000;
/** Si WaSender rechaza la clave, se deja de intentar por este tiempo. */
export const WASENDER_AUTH_PAUSE_MS = 10 * 60_000;

export type WaSenderFailureKind = "retry" | "auth" | "permanent";

/**
 * Qué hacer según el código HTTP. null = no hubo respuesta (red, tiempo agotado).
 * - 429 y 5xx, 408 o sin respuesta: error temporal, se reintenta.
 * - 401/403: la clave o la sesión no sirven; no se insiste.
 * - otros 4xx (número o texto inválido): no se reintenta.
 */
export function wasenderFailureKind(httpStatus: number | null): WaSenderFailureKind {
  if (httpStatus === null || httpStatus === 429 || httpStatus === 408 || httpStatus >= 500) return "retry";
  if (httpStatus === 401 || httpStatus === 403) return "auth";
  return "permanent";
}

/** Retry-After en segundos o fecha HTTP → ms (null si no viene o no se entiende). */
export function parseRetryAfter(value: string | null | undefined, nowMs = Date.now()): number | null {
  if (!value) return null;
  const s = Number(value.trim());
  if (Number.isFinite(s) && s >= 0) return Math.round(s * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : null;
}

/**
 * Resultado de un intento fallido. attempts = intentos ya hechos (incluye el que falló).
 * `pauseMs`: cuánto debe esperar TODO el envío del taller (429 o clave rechazada).
 */
export function wasenderAfterFailure(
  attempts: number,
  nowMs: number,
  httpStatus: number | null,
  retryAfterMs: number | null = null,
): { status: "queued" | "failed"; nextAttemptAt: number; pauseMs: number; stop: boolean } {
  const kind = wasenderFailureKind(httpStatus);
  if (kind === "auth") return { status: "failed", nextAttemptAt: nowMs, pauseMs: WASENDER_AUTH_PAUSE_MS, stop: true };
  if (kind === "permanent" || attempts >= WASENDER_MAX_ATTEMPTS) {
    return { status: "failed", nextAttemptAt: nowMs, pauseMs: httpStatus === 429 ? clamp(retryAfterMs ?? 60_000, 10_000, 10 * 60_000) : 0, stop: httpStatus === 429 };
  }
  if (httpStatus === 429) {
    const wait = clamp(retryAfterMs ?? 60_000 * attempts, 10_000, 10 * 60_000);
    return { status: "queued", nextAttemptAt: nowMs + wait, pauseMs: wait, stop: true };
  }
  const wait = WASENDER_RETRY_WAIT_MS[Math.max(0, Math.min(attempts, WASENDER_RETRY_WAIT_MS.length) - 1)]!;
  return { status: "queued", nextAttemptAt: nowMs + wait, pauseMs: 0, stop: false };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Pausa al azar entre dos mensajes (6 a 10 s). `rand` en [0, 1). */
export function wasenderSpacingMs(rand: number = Math.random()): number {
  const r = Number.isFinite(rand) ? clamp(rand, 0, 1) : 0.5;
  return Math.round(WASENDER_SPACING_MIN_MS + r * (WASENDER_SPACING_MAX_MS - WASENDER_SPACING_MIN_MS));
}

/** Cuánto falta para poder mandar el siguiente mensaje (0 = ya). */
export function wasenderWaitMs(nextAllowedAtMs: number | null | undefined, nowMs: number): number {
  return Math.max(0, Number(nextAllowedAtMs ?? 0) - nowMs);
}

/** ¿Hay otro envío en curso? (permiso/lease vigente) */
export function wasenderLockBusy(leaseUntilMs: number | null | undefined, nowMs: number): boolean {
  return Number(leaseUntilMs ?? 0) > nowMs;
}

// ---------------------------------------------------------------------------
// Cliente HTTP (fetch inyectable)
// ---------------------------------------------------------------------------

export const WASENDER_BASE_URL = "https://www.wasenderapi.com";

type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export type WaSenderSendResult =
  | { ok: true; msgId: string; jid: string | null; status: string | null }
  | { ok: false; httpStatus: number | null; error: string; retryAfterMs: number | null };

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Mensaje de error de la API (sin datos sensibles), recortado. */
function apiMessage(body: Record<string, unknown> | null): string {
  const m = body?.message ?? body?.error ?? (body?.errors && typeof body.errors === "object" ? Object.values(body.errors as Record<string, unknown>).flat()[0] : null);
  return typeof m === "string" ? m.replace(/\s+/g, " ").trim().slice(0, 160) : "";
}

/** Texto en español sencillo para el panel. Nunca incluye la clave. */
export function wasenderErrorText(httpStatus: number | null, message = ""): string {
  const extra = message ? ` (${message})` : "";
  if (httpStatus === null) return "No se pudo conectar con el servicio de mensajes. Se reintenta solo.";
  if (httpStatus === 401 || httpStatus === 403) return `El servicio de mensajes rechazó la clave. Revise la conexión del WhatsApp del taller${extra}.`;
  if (httpStatus === 429) return "El servicio pidió esperar por exceso de mensajes. Se reintenta solo.";
  if (httpStatus >= 500) return `El servicio de mensajes tuvo un error (${httpStatus}). Se reintenta solo.`;
  if (httpStatus === 404) return `No se encontró la conexión o el número${extra}.`;
  return `El mensaje no fue aceptado${extra || " (revise el número del cliente)"}.`;
}

async function call(fetchImpl: FetchLike, url: string, init: Parameters<FetchLike>[1], timeoutMs: number) {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, { ...init, ...(ctrl ? { signal: ctrl.signal } : {}) });
    const text = await res.text().catch(() => "");
    return { res, body: parseJson(text) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** POST /api/send-message { to, text } con "Authorization: Bearer <API key de la sesión>". */
export async function wasenderSendText(opts: {
  apiKey: string;
  to: string;
  text: string;
  fetchImpl?: FetchLike;
  baseUrl?: string;
  timeoutMs?: number;
  nowMs?: number;
}): Promise<WaSenderSendResult> {
  const fetchImpl = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const to = toWaSenderNumber(opts.to);
  if (!to) return { ok: false, httpStatus: 422, error: "Número de WhatsApp no válido", retryAfterMs: null };
  if (!opts.apiKey) return { ok: false, httpStatus: 401, error: wasenderErrorText(401, "falta la clave"), retryAfterMs: null };
  try {
    const { res, body } = await call(fetchImpl, `${opts.baseUrl ?? WASENDER_BASE_URL}/api/send-message`, {
      method: "POST",
      headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ to, text: opts.text }),
    }, opts.timeoutMs ?? 20_000);
    const data = (body?.data && typeof body.data === "object" ? body.data : {}) as Record<string, unknown>;
    if (res.ok && body?.success === true && data.msgId != null) {
      return { ok: true, msgId: String(data.msgId), jid: typeof data.jid === "string" ? data.jid : null, status: typeof data.status === "string" ? data.status : null };
    }
    const status = res.ok ? 502 : res.status; // 200 sin success: respuesta inesperada, se trata como temporal
    return { ok: false, httpStatus: status, error: wasenderErrorText(status, apiMessage(body)), retryAfterMs: parseRetryAfter(res.headers.get("retry-after"), opts.nowMs) };
  } catch {
    return { ok: false, httpStatus: null, error: wasenderErrorText(null), retryAfterMs: null };
  }
}

export type WaSenderSessionState = "connected" | "connecting" | "disconnected" | "bad_key" | "error";

/** Traduce el estado de GET /api/status. */
export function wasenderSessionState(raw: string | null | undefined): WaSenderSessionState {
  const s = String(raw ?? "").toLowerCase();
  if (s === "connected") return "connected";
  if (s === "connecting" || s === "initializing" || s === "pending") return "connecting";
  return "disconnected";
}

export const WASENDER_STATE_LABELS: Record<WaSenderSessionState, string> = {
  connected: "Conectado",
  connecting: "El WhatsApp del taller se está conectando",
  disconnected: "WhatsApp del taller desconectado: vuelva a vincularlo",
  bad_key: "El servicio rechazó la clave: revise la configuración",
  error: "No se pudo consultar el mensaje automático",
};

/** GET /api/status: estado de la sesión. Nunca devuelve la clave. */
export async function wasenderGetStatus(opts: { apiKey: string; fetchImpl?: FetchLike; baseUrl?: string; timeoutMs?: number }): Promise<{
  state: WaSenderSessionState;
  raw: string | null;
  httpStatus: number | null;
}> {
  const fetchImpl = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  if (!opts.apiKey) return { state: "bad_key", raw: null, httpStatus: null };
  try {
    const { res, body } = await call(fetchImpl, `${opts.baseUrl ?? WASENDER_BASE_URL}/api/status`, {
      method: "GET",
      headers: { Authorization: `Bearer ${opts.apiKey}`, Accept: "application/json" },
    }, opts.timeoutMs ?? 15_000);
    if (res.status === 401 || res.status === 403) return { state: "bad_key", raw: null, httpStatus: res.status };
    if (!res.ok) return { state: "error", raw: null, httpStatus: res.status };
    const raw = typeof body?.status === "string" ? body.status : typeof (body?.data as Record<string, unknown> | undefined)?.status === "string" ? String((body!.data as Record<string, unknown>).status) : null;
    return { state: wasenderSessionState(raw), raw: raw ? raw.slice(0, 40) : null, httpStatus: res.status };
  } catch {
    return { state: "error", raw: null, httpStatus: null };
  }
}

// ---------------------------------------------------------------------------
// Webhook (opcional): firma y estados de entrega
// ---------------------------------------------------------------------------

export type WaDelivery = "sent" | "delivered" | "read" | "failed";
export const WA_DELIVERY_LABELS: Record<WaDelivery, string> = { sent: "Enviado", delivered: "Entregado", read: "Leído", failed: "No entregado" };

/** Estado de entrega a partir de un número (estilo WhatsApp Web) o un texto. */
export function wasenderDelivery(v: unknown): WaDelivery | null {
  if (typeof v === "number") {
    if (v === 0) return "failed";
    if (v === 2) return "sent";
    if (v === 3) return "delivered";
    if (v === 4 || v === 5) return "read";
    return null;
  }
  const s = String(v ?? "").toLowerCase();
  if (!s) return null;
  if (/(error|fail)/.test(s)) return "failed";
  if (/(read|played)/.test(s)) return "read";
  if (/deliver/.test(s)) return "delivered";
  if (/(server_ack|^sent$)/.test(s)) return "sent";
  return null;
}

/**
 * Busca en el evento crudo los identificadores de mensaje (msgId) y el estado. Defensivo: el formato
 * exacto de los eventos de estado no está documentado, así que recorre el objeto (máximo 4 niveles).
 */
export function wasenderReceipts(payload: unknown): { event: string; items: Array<{ msgId: string; delivery: WaDelivery }> } {
  const root = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const event = typeof root.event === "string" ? root.event.slice(0, 60) : "";
  const items: Array<{ msgId: string; delivery: WaDelivery }> = [];
  const visit = (node: unknown, depth: number, inherited: WaDelivery | null) => {
    if (!node || typeof node !== "object" || depth > 4) return;
    if (Array.isArray(node)) {
      for (const n of node.slice(0, 50)) visit(n, depth + 1, inherited);
      return;
    }
    const o = node as Record<string, unknown>;
    const upd = o.update && typeof o.update === "object" ? (o.update as Record<string, unknown>) : null;
    const delivery = wasenderDelivery(o.status ?? upd?.status ?? o.receiptStatus) ?? inherited;
    const id = o.msgId ?? o.msg_id ?? o.messageId;
    if ((typeof id === "number" || (typeof id === "string" && /^[\w-]{1,80}$/.test(id))) && delivery) {
      items.push({ msgId: String(id), delivery });
    }
    for (const [k, v] of Object.entries(o)) if (k !== "update" && v && typeof v === "object") visit(v, depth + 1, delivery);
  };
  visit(root.data ?? root, 0, null);
  const seen = new Set<string>();
  return { event, items: items.filter((i) => (seen.has(i.msgId) ? false : (seen.add(i.msgId), true))) };
}

/** Orden de los estados: no se "baja" de leído a entregado si los eventos llegan desordenados. */
export function waDeliveryNewer(current: WaDelivery | null | undefined, next: WaDelivery): boolean {
  const rank: Record<WaDelivery, number> = { sent: 1, delivered: 2, read: 3, failed: 0 };
  if (!current) return true;
  if (next === "failed") return current === "sent";
  return rank[next] > rank[current];
}

// ---------------------------------------------------------------------------
// Textos para los avisos automáticos del servidor
// ---------------------------------------------------------------------------

/** "HAB1234" → "HAB-1234" (igual que el panel). */
export function plateLabel(plate: string | null | undefined): string {
  const p = String(plate ?? "");
  if (!p || isPlaceholderPlate(p)) return p;
  const m = /^([A-Z]+)(\d+)$/.exec(p);
  return m ? `${m[1]}-${m[2]}` : p;
}

/** Variables de la plantilla "Recordatorio de cita" (mismo texto que arma el panel). */
export function appointmentReminderVars(a: { customerName: string; startMs: number; vehicleLabel: string; plate: string }, taller: string) {
  const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("es-HN", { timeZone: "America/Tegucigalpa", ...o }).format(a.startMs);
  return {
    cliente: a.customerName.split(" ")[0] || a.customerName,
    taller,
    fecha: `el ${fmt({ weekday: "long", day: "numeric", month: "long" })} a las ${fmt({ hour: "numeric", minute: "2-digit" })}`,
    vehiculo: a.vehicleLabel,
    placa: a.plate ? plateLabel(a.plate) : "",
  };
}

/** Limpia la línea del vehículo cuando la cita no tiene vehículo (igual que el panel). */
export function cleanAppointmentText(text: string): string {
  return text.replace(/\nVehículo: \*\* \(placa \)/, "").replace(/ \(placa \)/, "");
}
