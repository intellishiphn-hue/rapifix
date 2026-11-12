/**
 * Aviso de "se guardó algo en el servidor" (cada callable que termina bien). Lo escuchan las cachés
 * de lectura (Finanzas) para no mostrar datos viejos después de un cambio.
 */
type Listener = () => void;
const listeners = new Set<Listener>();

export function onServerWrite(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function notifyServerWrite() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* un oyente con error no frena a los demás */
    }
  }
}
