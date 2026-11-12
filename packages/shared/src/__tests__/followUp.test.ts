import { describe, expect, it } from "vitest";
import {
  applyFollowUpAction, FOLLOW_UP_SINCE_DAY, followUpActionSchema, followUpDueDay, followUpDueLabel, followUpEventText, followUpsDue, orderFollowUp, type OrderFollowUp,
} from "../followUp";
import { DEFAULT_TEMPLATES, renderTemplate, templateBody, TEMPLATE_VARIABLES } from "../templates";

/** Instante de una fecha y hora en Honduras (UTC-6) */
const hn = (day: string, time = "10:00") => Date.parse(`${day}T${time}:00-06:00`);
const ts = (ms: number) => ({ toMillis: () => ms, toDate: () => new Date(ms) });

describe("followUpDueDay (día hábil siguiente, hora de Honduras)", () => {
  it("lunes a jueves: al día siguiente", () => {
    expect(followUpDueDay(hn("2026-11-09"))).toBe("2026-11-10"); // lunes → martes
    expect(followUpDueDay(hn("2026-11-10"))).toBe("2026-11-11");
    expect(followUpDueDay(hn("2026-11-11"))).toBe("2026-11-12");
    expect(followUpDueDay(hn("2026-11-12"))).toBe("2026-11-13"); // jueves → viernes
  });
  it("viernes: el sábado (el taller abre sábado)", () => {
    expect(followUpDueDay(hn("2026-11-13"))).toBe("2026-11-14");
  });
  it("sábado: el lunes (domingo cerrado)", () => {
    expect(followUpDueDay(hn("2026-11-14"))).toBe("2026-11-16");
  });
  it("domingo (si se entregara): el lunes", () => {
    expect(followUpDueDay(hn("2026-11-15"))).toBe("2026-11-16");
  });
  it("usa la hora de Honduras, no la UTC", () => {
    // Viernes 13 a las 11:30 p.m. en Honduras ya es sábado 14 en UTC: sigue siendo entrega del viernes
    expect(followUpDueDay(hn("2026-11-13", "23:30"))).toBe("2026-11-14");
    // Sábado 14 a las 11:30 p.m. en Honduras: lunes
    expect(followUpDueDay(hn("2026-11-14", "23:30"))).toBe("2026-11-16");
    // Lunes 00:15 en Honduras (domingo 6:15 a.m. UTC es otra cosa): martes
    expect(followUpDueDay(hn("2026-11-16", "00:15"))).toBe("2026-11-17");
  });
  it("cambio de mes y de año", () => {
    expect(followUpDueDay(hn("2026-11-30"))).toBe("2026-12-01");
    expect(followUpDueDay(hn("2026-12-31"))).toBe("2027-01-01");
  });
});

describe("orderFollowUp y followUpsDue", () => {
  const order = (id: string, deliveredDay: string, followUp?: Partial<OrderFollowUp> | null, status = "DELIVERED") => ({
    id, status, deliveredAt: ts(hn(deliveredDay)),
    followUp: followUp === null ? null : followUp ? ({ status: "pending", open: true, dueDay: followUpDueDay(hn(deliveredDay)), ...followUp } as OrderFollowUp) : undefined,
  });

  it("órdenes viejas sin seguimiento no generan uno (solo desde el día de corte)", () => {
    expect(FOLLOW_UP_SINCE_DAY).toBe("2026-11-11");
    expect(orderFollowUp(order("a", "2026-11-10", null))).toBeNull();
    const v = orderFollowUp(order("b", "2026-11-11", null));
    expect(v).toMatchObject({ dueDay: "2026-11-12", status: "pending", open: true, virtual: true });
  });

  it("solo aplica a órdenes entregadas", () => {
    expect(orderFollowUp(order("a", "2026-11-12", {}, "READY"))).toBeNull();
  });

  it("muestra los de hoy y los atrasados de los últimos 7 días, sin los resueltos ni los de mañana", () => {
    const today = "2026-11-12";
    const list = [
      order("hoy", "2026-11-11", {}),
      order("atrasado", "2026-11-09", { status: "sent" }), // tocaba el 10
      order("viejo", "2026-11-02", {}), // tocaba el 3: fuera de los 7 días
      order("manana", "2026-11-12", {}), // toca mañana
      order("hecho", "2026-11-11", { status: "done", open: false, result: "ok" }),
      order("descartado", "2026-11-11", { status: "dismissed", open: false }),
    ];
    const rows = followUpsDue(list, today);
    expect(rows.map((r) => r.order.id)).toEqual(["hoy", "atrasado"]);
    expect(rows[0]).toMatchObject({ overdue: false, lateDays: 0 });
    expect(rows[1]).toMatchObject({ overdue: true, lateDays: 2 });
    expect(followUpDueLabel(rows[0]!)).toBe("Hoy");
    expect(followUpDueLabel(rows[1]!)).toBe("Atrasado 2 días");
    expect(followUpsDue(list, today, { all: true }).map((r) => r.order.id)).toEqual(["hoy", "atrasado", "viejo"]);
  });
});

describe("acciones del seguimiento", () => {
  const base = { dueDay: "2026-11-12", status: "pending" as const, open: true };
  const actor = { uid: "u1", name: "Karla" };

  it("enviado sigue abierto hasta registrar el resultado", () => {
    expect(applyFollowUpAction(base, { orderId: "o", action: "sent", via: "manual" }, actor)).toMatchObject({ status: "sent", open: true, sentByName: "Karla" });
  });
  it("resultado y descarte lo cierran", () => {
    expect(applyFollowUpAction(base, { orderId: "o", action: "result", result: "problem", note: "Ruido al frenar" }, actor))
      .toMatchObject({ status: "done", open: false, result: "problem", note: "Ruido al frenar" });
    expect(applyFollowUpAction(base, { orderId: "o", action: "dismiss", reason: "Sin respuesta" }, actor))
      .toMatchObject({ status: "dismissed", open: false, dismissReason: "Sin respuesta" });
  });
  it("mandar otra vez un seguimiento resuelto no lo reabre", () => {
    expect(applyFollowUpAction({ ...base, status: "done", open: false }, { orderId: "o", action: "sent" }, actor)).not.toHaveProperty("status");
  });
  it("valida la entrada y arma el texto interno del historial", () => {
    expect(followUpActionSchema.safeParse({ orderId: "o", action: "result", result: "maybe" }).success).toBe(false);
    expect(followUpEventText({ orderId: "o", action: "sent" }, "Karla")).toBe("Seguimiento post-servicio enviado por Karla");
    expect(followUpEventText({ orderId: "o", action: "result", result: "ok" }, "Karla")).toBe("Seguimiento post-servicio: cliente reporta que todo está bien (registrado por Karla)");
    expect(followUpEventText({ orderId: "o", action: "dismiss", reason: "No aplica" }, "Karla")).toBe("Seguimiento post-servicio descartado por Karla: No aplica");
  });
});

describe("plantilla Seguimiento post-servicio", () => {
  const t = DEFAULT_TEMPLATES.find((x) => x.key === "seguimiento")!;

  it("existe, en usted, sin emojis ni rayas largas", () => {
    expect(t.name).toBe("Seguimiento post-servicio");
    expect(templateBody("seguimiento")).toBe(t.body);
    expect(t.body).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(t.body).not.toMatch(/[—–]/);
    expect(t.body).toMatch(/le atendemos/);
    expect(t.body).not.toMatch(/\btú\b|\bte\b/i);
  });

  it("solo usa variables existentes y se llena bien", () => {
    const used = [...t.body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]);
    for (const v of used) expect(TEMPLATE_VARIABLES as readonly string[]).toContain(v);
    expect(renderTemplate(t.body, { cliente: "Carlos", taller: "RAPIFIX", vehiculo: "Toyota Corolla 2016", placa: "HCB 4521" })).toBe(
      "Buen día, Carlos. Le saludamos de *RAPIFIX*.\n\nQueremos saber cómo se ha sentido su *Toyota Corolla 2016* (placa HCB 4521) después del servicio que le realizamos. ¿Todo está funcionando bien?\n\nSi nota cualquier detalle, con gusto le atendemos. Estamos a la orden para lo que necesite.",
    );
  });
});

describe("mainServiceOf", () => {
  it("toma la mano de obra o servicio de mayor monto; si no hay, cualquier línea", async () => {
    const { mainServiceOf } = await import("../followUp");
    expect(mainServiceOf([
      { type: "part", description: "Repuesto", lineTotal: 179000 },
      { type: "service", description: "Diagnóstico del electrico", lineTotal: 50000 },
      { type: "labor", description: "Cambio de alternador", lineTotal: 80000 },
    ])).toBe("Cambio de alternador");
    expect(mainServiceOf([{ type: "part", description: "Batería", lineTotal: 300000 }])).toBe("Batería");
    expect(mainServiceOf([])).toBe("");
  });
});
