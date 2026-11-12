import { describe, expect, it } from "vitest";
import { computeQuote, type QuoteItem } from "../quote";
import { applyCostChanges, costFinanceEffect, COST_FINANCE_TEXT, quoteProfit } from "../quoteCosts";
import { computeOrderFinance } from "../orderFinance";
import { createPromiseCache } from "../promiseCache";

/** El caso de la captura del dueño: repuesto L 1,790.00 y "Diagnóstico del electrico" L 500.00. */
const capture = (partCost: number, svcCost: number, productId: string | null = null): QuoteItem[] =>
  computeQuote([
    { id: "i1", type: "part", productId, description: "Repuesto", qty: 1, unitCost: partCost, unitPrice: 179000, discount: 0, taxable: true },
    { id: "i2", type: "service", description: "Diagnóstico del electrico", qty: 1, unitCost: svcCost, unitPrice: 50000, discount: 0, taxable: true },
  ], 15).items;

describe("utilidad con costos editados (repuesto y servicio)", () => {
  it("la captura: costos 1500 y 100 dan L 690.00 (30.1 %)", () => {
    const items = capture(150000, 10000);
    const p = quoteProfit(items);
    expect(p).toBe(69000);
    expect(Math.round((p / 229000) * 1000) / 10).toBe(30.1);
  });

  it("editar el costo del repuesto y del servicio cambia la utilidad", () => {
    const before = capture(150000, 10000);
    const { items, changes } = applyCostChanges(before, [{ itemId: "i1", unitCost: 165000 }, { itemId: "i2", unitCost: 5000 }], { strict: true });
    expect(changes).toHaveLength(2);
    // 2,290 − 1,650 − 50 = 590
    expect(quoteProfit(items)).toBe(59000);
    expect(quoteProfit(before)).toBe(69000);
  });

  it("el mismo costo que ya estaba no cuenta como cambio", () => {
    const { changes } = applyCostChanges(capture(150000, 10000), [{ itemId: "i1", unitCost: 150000 }], { strict: true });
    expect(changes).toHaveLength(0);
  });
});

describe("computeOrderFinance usa el costo editado de la línea", () => {
  const order = { totals: { subtotal: 229000, discount: 0, tax: 34350, total: 263350 } };

  it("con costos editados da lo mismo que el diálogo", () => {
    const f = computeOrderFinance(order, { items: capture(150000, 10000), totals: { tax: 34350 } as never });
    expect(f.revenue).toBe(229000);
    expect(f.cost).toBe(160000);
    expect(f.profit).toBe(69000);
    expect(f.profit).toBe(quoteProfit(capture(150000, 10000)));
  });

  it("el costo editado del repuesto manda sobre el de las salidas de inventario y el promedio", () => {
    const items = capture(150000, 10000, "prod-1");
    const f = computeOrderFinance(order, { items }, { movementCost: () => 120000, avgCost: () => 110000 });
    expect(f.lines[0]!.cost).toBe(150000);
    expect(f.lines[0]!.estimated).toBe(false);
    expect(f.profit).toBe(69000);
    // Después de editar el costo (1500 → 1650) Finanzas cambia aunque el inventario diga otra cosa
    const edited = applyCostChanges(items, [{ itemId: "i1", unitCost: 165000 }]).items;
    expect(computeOrderFinance(order, { items: edited }, { movementCost: () => 120000 }).profit).toBe(54000);
  });

  it("solo si el repuesto queda en cero usa el costo de inventario", () => {
    const items = capture(0, 10000, "prod-1");
    expect(computeOrderFinance(order, { items }, { movementCost: () => 120000 }).lines[0]!.cost).toBe(120000);
    const est = computeOrderFinance(order, { items }, { avgCost: () => 110000 });
    expect(est.lines[0]!.cost).toBe(110000);
    expect(est.lines[0]!.estimated).toBe(true);
  });

  it("el costo del servicio editado se resta tal cual", () => {
    const a = computeOrderFinance(order, { items: capture(150000, 10000) });
    const b = computeOrderFinance(order, { items: applyCostChanges(capture(150000, 10000), [{ itemId: "i2", unitCost: 30000 }]).items });
    expect(a.profit - b.profit).toBe(20000);
  });
});

describe("costFinanceEffect", () => {
  it("dice cuándo Finanzas ya usa los costos", () => {
    expect(costFinanceEffect({ approvedChanged: true, hasOrder: true, delivered: true })).toBe("applied");
    expect(costFinanceEffect({ approvedChanged: true, hasOrder: true, delivered: false })).toBe("pendingDelivery");
    expect(costFinanceEffect({ approvedChanged: true, hasOrder: false, delivered: false })).toBe("noOrder");
    expect(costFinanceEffect({ approvedChanged: false, hasOrder: true, delivered: true })).toBe("notApproved");
    for (const t of Object.values(COST_FINANCE_TEXT)) expect(t).not.toMatch(/[—–]/);
  });
});

describe("createPromiseCache (caché de Finanzas)", () => {
  it("reproduce el error: sin vaciar la caché, la misma clave devuelve los datos viejos", async () => {
    let now = 0;
    const cache = createPromiseCache({ ttlMs: 60_000, now: () => now });
    let profit = 109000;
    const load = () => Promise.resolve(profit);
    expect(await cache.get("core|mes|0", load)).toBe(109000);
    profit = 69000; // se guardan los costos nuevos
    expect(await cache.get("core|mes|0", load)).toBe(109000); // antes: así quedaba toda la sesión
    cache.clear(); // ahora: se vacía al guardar y al entrar a Finanzas
    expect(await cache.get("core|mes|0", load)).toBe(69000);
  });

  it("vence sola después del tiempo indicado", async () => {
    let now = 0;
    const cache = createPromiseCache({ ttlMs: 60_000, now: () => now });
    let v = 1;
    const load = () => Promise.resolve(v);
    expect(await cache.get("k", load)).toBe(1);
    v = 2;
    now = 59_999;
    expect(await cache.get("k", load)).toBe(1);
    now = 60_000;
    expect(await cache.get("k", load)).toBe(2);
  });

  it("no guarda errores y respeta el máximo de entradas", async () => {
    const cache = createPromiseCache({ ttlMs: 60_000, max: 2 });
    await expect(cache.get("e", () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await cache.get("e", () => Promise.resolve("ok"))).toBe("ok");
    await cache.get("a", () => Promise.resolve(1));
    await cache.get("b", () => Promise.resolve(2));
    expect(cache.size).toBe(2);
  });
});
