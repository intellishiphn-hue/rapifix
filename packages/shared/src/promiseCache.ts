/**
 * Caché de promesas por clave con vencimiento. La usa Finanzas (navegador) para no volver a leer todo
 * al cambiar de pestaña. Lógica pura para poder probarla.
 *
 * Por qué vence: antes la caché vivía toda la sesión y la clave solo cambiaba con el botón "Actualizar"
 * (un contador que vuelve a 0 al entrar de nuevo a Finanzas). Resultado: después de "Editar costos",
 * Finanzas y la tarjeta de utilidad del Dashboard seguían mostrando lo que se leyó la primera vez.
 * Ahora cada entrada vence (`ttlMs`) y `clear()` la vacía cuando se guarda algo en el servidor.
 */
export interface PromiseCache {
  get<T>(key: string, load: () => Promise<T>): Promise<T>;
  clear(): void;
  readonly size: number;
}

export function createPromiseCache(opts: { ttlMs: number; max?: number; now?: () => number }): PromiseCache {
  const now = opts.now ?? Date.now;
  const max = opts.max ?? 40;
  const map = new Map<string, { p: Promise<unknown>; at: number }>();
  return {
    get<T>(key: string, load: () => Promise<T>): Promise<T> {
      const hit = map.get(key);
      if (hit && now() - hit.at < opts.ttlMs) return hit.p as Promise<T>;
      const p = load();
      const entry = { p: p as Promise<unknown>, at: now() };
      map.delete(key);
      map.set(key, entry);
      // Un error no se guarda: el siguiente intento vuelve a leer
      p.catch(() => {
        if (map.get(key) === entry) map.delete(key);
      });
      while (map.size > max) {
        const first = map.keys().next().value;
        if (first === undefined) break;
        map.delete(first);
      }
      return p;
    },
    clear() {
      map.clear();
    },
    get size() {
      return map.size;
    },
  };
}
