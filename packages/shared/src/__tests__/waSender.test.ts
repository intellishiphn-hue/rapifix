import { describe, expect, it, vi } from "vitest";
import {
  appointmentReminderVars, cleanAppointmentText, inWaAutoWindow, nextDayKey, nextWaAutoWindow, parseRetryAfter, toWaSenderNumber, waAutoWindow,
  waDailyAutoDue, waDeliveryNewer, wasenderAfterFailure, wasenderDelivery, wasenderFailureKind, wasenderGetStatus, wasenderLockBusy,
  wasenderReceipts, wasenderSendText, wasenderSpacingMs, wasenderWaitMs, waScheduleLabel, waSenderSendAt, WASENDER_AUTH_PAUSE_MS,
  WASENDER_SPACING_MAX_MS, WASENDER_SPACING_MIN_MS,
} from "../waSender";
import { outboxProvider, waAutoSettings, waAvailability, waEventForStatus, queueWhatsAppSchema } from "../waAuto";
import { renderTemplate, DEFAULT_TEMPLATES } from "../templates";

// 2026-12-14 es lunes. hn(día, hora) = hora de Honduras (UTC-6).
const hn = (day: number, h: number, m = 0) => Date.UTC(2026, 11, day, h + 6, m, 0);
const MON = 14, SAT = 19, SUN = 20;

describe("número E.164 para WaSender", () => {
  it("8 dígitos de Honduras pasan a +504", () => {
    expect(toWaSenderNumber("9285-4852")).toBe("+50492854852");
    expect(toWaSenderNumber("92854852")).toBe("+50492854852");
    expect(toWaSenderNumber("+504 9285 4852")).toBe("+50492854852");
  });
  it("respeta otros países y rechaza números imposibles", () => {
    expect(toWaSenderNumber("+1 (305) 555-1234")).toBe("+13055551234");
    expect(toWaSenderNumber("12345")).toBe("");
    expect(toWaSenderNumber("+504 9285")).toBe("");
    expect(toWaSenderNumber("")).toBe("");
    expect(toWaSenderNumber(null)).toBe("");
  });
});

describe("sin límite de horario (franja opcional solo para automáticos)", () => {
  it("los mensajes de un clic salen ya a cualquier hora, aunque la franja esté activa", () => {
    expect(waSenderSendAt(hn(MON, 23, 30))).toEqual({ sendAt: hn(MON, 23, 30), scheduled: false });
    expect(waSenderSendAt(hn(SUN, 3), { hoursOnly: true, from: 7, to: 20 })).toEqual({ sendAt: hn(SUN, 3), scheduled: false });
  });
  it("los automáticos también salen ya si la franja está apagada (por defecto)", () => {
    expect(waSenderSendAt(hn(MON, 22), { auto: true })).toEqual({ sendAt: hn(MON, 22), scheduled: false });
    expect(waSenderSendAt(hn(MON, 22), { auto: true, hoursOnly: false, from: 7, to: 18 }).scheduled).toBe(false);
  });
  it("con la franja activa, un automático fuera de ella espera al inicio", () => {
    expect(waSenderSendAt(hn(MON, 10), { auto: true, hoursOnly: true, from: 7, to: 18 })).toEqual({ sendAt: hn(MON, 10), scheduled: false });
    expect(waSenderSendAt(hn(MON, 5), { auto: true, hoursOnly: true, from: 7, to: 18 })).toEqual({ sendAt: hn(MON, 7), scheduled: true });
    expect(waSenderSendAt(hn(MON, 19), { auto: true, hoursOnly: true, from: 7, to: 18 })).toEqual({ sendAt: hn(MON + 1, 7), scheduled: true });
    // 23:30 en Honduras ya es otro día en UTC: igual sale a las 7 del día siguiente de Honduras
    expect(nextWaAutoWindow(hn(SAT, 23, 30), 7, 18)).toBe(hn(SUN, 7));
    expect(inWaAutoWindow(hn(MON, 17, 59), 7, 18)).toBe(true);
    expect(inWaAutoWindow(hn(MON, 18), 7, 18)).toBe(false);
  });
  it("horas inválidas vuelven a las de fábrica", () => {
    expect(waAutoWindow(9, 9)).toEqual({ from: 7, to: 20 });
    expect(waAutoWindow(-1, 30)).toEqual({ from: 7, to: 20 });
    expect(waAutoWindow(8, 17)).toEqual({ from: 8, to: 17 });
  });
  it("texto de la hora programada", () => {
    expect(waScheduleLabel(hn(MON + 1, 7), hn(MON, 20))).toMatch(/^mañana a las 7:00/);
    expect(waScheduleLabel(hn(MON, 7), hn(MON, 5))).toMatch(/^hoy a las 7:00/);
    expect(waScheduleLabel(hn(MON + 7, 7), hn(SAT, 17))).toMatch(/^el lunes,? 21 de diciembre a las 7:00/);
  });
  it("recordatorio un día antes y avisos del día (desde las 8:00, todos los días)", () => {
    expect(nextDayKey("2026-12-14")).toBe("2026-12-15");
    expect(nextDayKey("2026-12-31")).toBe("2027-01-01");
    expect(waDailyAutoDue(hn(MON, 7, 59), null)).toBe(false);
    expect(waDailyAutoDue(hn(MON, 8), null)).toBe(true);
    expect(waDailyAutoDue(hn(MON, 9), "2026-12-14")).toBe(false);
    expect(waDailyAutoDue(hn(SUN, 9), null)).toBe(true);
  });
});

describe("reintentos según código HTTP", () => {
  it("clasifica errores", () => {
    expect(wasenderFailureKind(null)).toBe("retry");
    expect(wasenderFailureKind(429)).toBe("retry");
    expect(wasenderFailureKind(500)).toBe("retry");
    expect(wasenderFailureKind(503)).toBe("retry");
    expect(wasenderFailureKind(401)).toBe("auth");
    expect(wasenderFailureKind(403)).toBe("auth");
    expect(wasenderFailureKind(400)).toBe("permanent");
    expect(wasenderFailureKind(422)).toBe("permanent");
  });
  it("5xx reintenta hasta 3 intentos", () => {
    expect(wasenderAfterFailure(1, 0, 500)).toEqual({ status: "queued", nextAttemptAt: 60_000, pauseMs: 0, stop: false });
    expect(wasenderAfterFailure(2, 0, null)).toEqual({ status: "queued", nextAttemptAt: 300_000, pauseMs: 0, stop: false });
    expect(wasenderAfterFailure(3, 0, 502).status).toBe("failed");
  });
  it("4xx de datos no se reintenta; 401 pausa todo el envío", () => {
    expect(wasenderAfterFailure(1, 0, 422)).toMatchObject({ status: "failed", stop: false });
    expect(wasenderAfterFailure(1, 0, 401)).toMatchObject({ status: "failed", stop: true, pauseMs: WASENDER_AUTH_PAUSE_MS });
  });
  it("429 espera lo que diga Retry-After (entre 10 s y 10 min) y detiene la tanda", () => {
    expect(wasenderAfterFailure(1, 0, 429, 30_000)).toEqual({ status: "queued", nextAttemptAt: 30_000, pauseMs: 30_000, stop: true });
    expect(wasenderAfterFailure(1, 0, 429, 1_000).nextAttemptAt).toBe(10_000);
    expect(wasenderAfterFailure(1, 0, 429, null).nextAttemptAt).toBe(60_000);
    expect(wasenderAfterFailure(1, 0, 429, 99 * 60_000).nextAttemptAt).toBe(600_000);
  });
  it("lee Retry-After", () => {
    expect(parseRetryAfter("12")).toBe(12_000);
    expect(parseRetryAfter("Wed, 16 Dec 2026 12:00:30 GMT", Date.UTC(2026, 11, 16, 12, 0, 0))).toBe(30_000);
    expect(parseRetryAfter("")).toBeNull();
    expect(parseRetryAfter("pronto")).toBeNull();
  });
});

describe("espaciado entre mensajes", () => {
  it("6 a 10 segundos con variación", () => {
    expect(wasenderSpacingMs(0)).toBe(WASENDER_SPACING_MIN_MS);
    expect(wasenderSpacingMs(0.999999)).toBe(WASENDER_SPACING_MAX_MS);
    expect(wasenderSpacingMs(0.5)).toBe(8_000);
    expect(wasenderSpacingMs(Number.NaN)).toBe(8_000);
    for (let i = 0; i < 50; i++) {
      const v = wasenderSpacingMs();
      expect(v).toBeGreaterThanOrEqual(6_000);
      expect(v).toBeLessThanOrEqual(10_000);
    }
  });
  it("espera y lease", () => {
    expect(wasenderWaitMs(10_000, 4_000)).toBe(6_000);
    expect(wasenderWaitMs(10_000, 12_000)).toBe(0);
    expect(wasenderWaitMs(null, 12_000)).toBe(0);
    expect(wasenderLockBusy(5_000, 4_000)).toBe(true);
    expect(wasenderLockBusy(5_000, 5_000)).toBe(false);
    expect(wasenderLockBusy(null, 1)).toBe(false);
  });
});

type Res = { status: number; body?: unknown; headers?: Record<string, string> };
const mockFetch = (r: Res | Error) => vi.fn(async (_url: string, _init?: { headers?: Record<string, string>; body?: string; method?: string }) => {
  if (r instanceof Error) throw r;
  return {
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    headers: { get: (n: string) => r.headers?.[n.toLowerCase()] ?? null },
    text: async () => (typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {})),
  };
});

describe("cliente WaSender (fetch simulado)", () => {
  it("envío correcto: manda E.164, Bearer y devuelve msgId", async () => {
    const f = mockFetch({ status: 200, body: { success: true, data: { msgId: 12345, jid: "50492854852@s.whatsapp.net", status: "in_progress" } } });
    const r = await wasenderSendText({ apiKey: "clave-prueba", to: "9285-4852", text: "Hola", fetchImpl: f });
    expect(r).toEqual({ ok: true, msgId: "12345", jid: "50492854852@s.whatsapp.net", status: "in_progress" });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://www.wasenderapi.com/api/send-message");
    expect(init?.method).toBe("POST");
    expect(init?.headers?.Authorization).toBe("Bearer clave-prueba");
    expect(init?.headers?.["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init!.body!)).toEqual({ to: "+50492854852", text: "Hola" });
  });
  it("401: error legible sin la clave", async () => {
    const r = await wasenderSendText({ apiKey: "secreta-123", to: "+50492854852", text: "x", fetchImpl: mockFetch({ status: 401, body: { message: "Unauthenticated." } }) });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.httpStatus).toBe(401);
    expect(r.error).toMatch(/rechazó la clave/);
    expect(r.error).not.toContain("secreta-123");
  });
  it("429 con Retry-After", async () => {
    const r = await wasenderSendText({ apiKey: "k", to: "+50492854852", text: "x", fetchImpl: mockFetch({ status: 429, headers: { "retry-after": "20" }, body: { message: "Too Many Requests" } }) });
    expect(r).toMatchObject({ ok: false, httpStatus: 429, retryAfterMs: 20_000 });
  });
  it("500 y caída de red son temporales", async () => {
    const r500 = await wasenderSendText({ apiKey: "k", to: "+50492854852", text: "x", fetchImpl: mockFetch({ status: 500, body: "<html>" }) });
    expect(r500).toMatchObject({ ok: false, httpStatus: 500 });
    const net = await wasenderSendText({ apiKey: "k", to: "+50492854852", text: "x", fetchImpl: mockFetch(new Error("ECONNRESET")) });
    expect(net).toMatchObject({ ok: false, httpStatus: null });
    expect(wasenderFailureKind(net.ok ? 0 : net.httpStatus)).toBe("retry");
  });
  it("200 sin success se trata como temporal; 422 de datos como permanente", async () => {
    const odd = await wasenderSendText({ apiKey: "k", to: "+50492854852", text: "x", fetchImpl: mockFetch({ status: 200, body: { success: false } }) });
    expect(odd).toMatchObject({ ok: false, httpStatus: 502 });
    const bad = await wasenderSendText({ apiKey: "k", to: "+50492854852", text: "x", fetchImpl: mockFetch({ status: 422, body: { message: "The to field is invalid." } }) });
    expect(bad).toMatchObject({ ok: false, httpStatus: 422 });
    if (!bad.ok) expect(bad.error).toContain("The to field is invalid.");
  });
  it("número inválido no llama a la API", async () => {
    const f = mockFetch({ status: 200, body: {} });
    const r = await wasenderSendText({ apiKey: "k", to: "123", text: "x", fetchImpl: f });
    expect(r).toMatchObject({ ok: false, httpStatus: 422 });
    expect(f).not.toHaveBeenCalled();
  });
  it("estado de la sesión", async () => {
    expect(await wasenderGetStatus({ apiKey: "k", fetchImpl: mockFetch({ status: 200, body: { status: "connected" } }) })).toMatchObject({ state: "connected", raw: "connected" });
    expect(await wasenderGetStatus({ apiKey: "k", fetchImpl: mockFetch({ status: 200, body: { status: "need_scan" } }) })).toMatchObject({ state: "disconnected" });
    expect(await wasenderGetStatus({ apiKey: "k", fetchImpl: mockFetch({ status: 401, body: {} }) })).toMatchObject({ state: "bad_key" });
    expect(await wasenderGetStatus({ apiKey: "k", fetchImpl: mockFetch(new Error("x")) })).toMatchObject({ state: "error" });
    expect(await wasenderGetStatus({ apiKey: "" })).toMatchObject({ state: "bad_key" });
  });
});

describe("webhook de estados (defensivo)", () => {
  it("encuentra msgId y estado en formatos distintos", () => {
    expect(wasenderReceipts({ event: "messages.update", data: [{ msgId: 77, update: { status: 3 } }] })).toEqual({ event: "messages.update", items: [{ msgId: "77", delivery: "delivered" }] });
    expect(wasenderReceipts({ event: "message-receipt.update", data: { message: { msgId: "88" }, status: "read" } }).items).toEqual([{ msgId: "88", delivery: "read" }]);
    expect(wasenderReceipts({ event: "messages.upsert", data: { messages: { key: { id: "ABC" } } } }).items).toEqual([]);
    expect(wasenderReceipts(null)).toEqual({ event: "", items: [] });
    expect(wasenderReceipts("texto")).toEqual({ event: "", items: [] });
  });
  it("traduce estados y no retrocede", () => {
    expect(wasenderDelivery(0)).toBe("failed");
    expect(wasenderDelivery(4)).toBe("read");
    expect(wasenderDelivery("DELIVERY_ACK")).toBe("delivered");
    expect(wasenderDelivery("pending")).toBeNull();
    expect(waDeliveryNewer("read", "delivered")).toBe(false);
    expect(waDeliveryNewer("sent", "read")).toBe(true);
    expect(waDeliveryNewer(null, "sent")).toBe(true);
    expect(waDeliveryNewer("delivered", "failed")).toBe(false);
  });
});

describe("configuración del proveedor", () => {
  it("sin proveedor guardado: OpenWA si estaba encendido, si no manual", () => {
    expect(waAutoSettings({ waAuto: true }).provider).toBe("openwa");
    expect(waAutoSettings({}).provider).toBe("manual");
    expect(waAutoSettings({ provider: "wasender" })).toMatchObject({ provider: "wasender", waAuto: true });
    expect(waAutoSettings({ provider: "manual", waAuto: true })).toMatchObject({ provider: "manual", waAuto: false });
    expect(waAutoSettings({ provider: "otro" }).provider).toBe("manual");
  });
  it("avisos automáticos apagados por defecto, salvo los de estado si 'Enviar sin preguntar' estaba encendido", () => {
    expect(Object.values(waAutoSettings({ provider: "wasender" }).autoEvents).every((v) => v === false)).toBe(true);
    const s = waAutoSettings({ waAuto: true, waAutoSilent: true });
    expect(s.autoEvents).toMatchObject({ quoteReady: true, vehicleReady: true, orderStatus: true, carwashReady: false, appointmentReminder: false, followUp: false });
    expect(waAutoSettings({ waAutoSilent: true, autoEvents: { vehicleReady: false } }).autoEvents.vehicleReady).toBe(false);
  });
  it("evento por estado, proveedor del mensaje y disponibilidad en la nube", () => {
    expect(waEventForStatus("READY")).toBe("vehicleReady");
    expect(waEventForStatus("QUOTE_SENT")).toBe("quoteReady");
    expect(waEventForStatus("IN_REPAIR")).toBe("orderStatus");
    expect(outboxProvider({})).toBe("openwa");
    expect(outboxProvider({ provider: "wasender" })).toBe("wasender");
    const cloud = waAutoSettings({ provider: "wasender" });
    expect(waAvailability(cloud, null, 0)).toBe("ready");
    expect(waAvailability(cloud, null, 0, { state: "bad_key" })).toBe("cloud_key");
    expect(waAvailability(cloud, null, 0, { state: "disconnected" })).toBe("cloud_unlinked");
    expect(waAvailability(waAutoSettings({ provider: "manual" }), null, 0)).toBe("off");
  });
  it("la cola marca los avisos automáticos y la franja viene apagada", () => {
    expect(queueWhatsAppSchema.parse({ to: "92854852", body: "Hola", auto: true }).auto).toBe(true);
    expect(waAutoSettings({ provider: "wasender" })).toMatchObject({ autoHoursOnly: false, autoFromHour: 7, autoToHour: 20 });
    expect(waAutoSettings({ autoHoursOnly: true, autoFromHour: 8, autoToHour: 17 })).toMatchObject({ autoHoursOnly: true, autoFromHour: 8, autoToHour: 17 });
  });
});

describe("texto del recordatorio de cita del servidor", () => {
  it("igual al del panel", () => {
    const body = DEFAULT_TEMPLATES.find((t) => t.key === "cita_recordatorio")!.body;
    const text = cleanAppointmentText(renderTemplate(body, appointmentReminderVars({ customerName: "Juan Pérez", startMs: hn(15, 8, 30), vehicleLabel: "Toyota Hilux 2021", plate: "HAB1234" }, "RAPIFIX")));
    expect(text).toContain("¡Hola Juan!");
    expect(text).toContain("*el martes, 15 de diciembre a las 8:30");
    expect(text).toContain("Vehículo: *Toyota Hilux 2021* (placa HAB-1234)");
    const sinCarro = cleanAppointmentText(renderTemplate(body, appointmentReminderVars({ customerName: "Ana", startMs: hn(15, 9), vehicleLabel: "", plate: "" }, "RAPIFIX")));
    expect(sinCarro).not.toContain("Vehículo");
  });
});
