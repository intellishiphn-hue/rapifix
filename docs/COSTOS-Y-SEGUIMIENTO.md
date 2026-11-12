# Costos en Finanzas y seguimiento post-servicio

## Editar costos: qué cuenta Finanzas

- Finanzas (y las comisiones por referido y el pago a técnicos) usan **la cotización aprobada vigente de las órdenes entregadas**.
  Una orden abierta no aparece en Finanzas hasta que se entrega.
- **Regla de costo de repuestos:** manda el costo interno de la línea (lo que se escribe en "Editar costos").
  Solo si queda en cero, Finanzas usa el costo de las salidas de inventario de esa orden y, si no hay, el costo promedio actual
  del producto (marcado como estimado). Ver `resolvePartCost` en `packages/shared/src/orderFinance.ts`.
- Al corregir costos en una **modificación abierta** (enviada o en borrador) de una cotización aprobada, el mismo cambio se aplica
  también a la aprobada vigente en las líneas que siguen iguales (mismo id, tipo y producto o servicio, y mismo costo anterior).
  Antes solo se aplicaba en sentido contrario (de la aprobada a la modificación).
- El aviso al guardar dice si Finanzas ya usa los valores o cuándo los usará (`costFinanceEffect`).

### Error corregido (nov 2026): "los costos no se actualizan en Finanzas"

`updateQuoteCosts` guardaba bien. El problema era la caché de lectura de Finanzas (`finance-analytics/data.ts`): duraba toda la
sesión del navegador y su clave solo cambiaba con el botón "Actualizar", un contador que vuelve a 0 al entrar otra vez a Finanzas.
La tarjeta "Utilidad del mes" del Dashboard usaba siempre la clave 0, así que lo leído al abrir el Dashboard se reusaba en Finanzas
hasta recargar la página. Ahora la caché (`createPromiseCache`, en shared) vence al minuto, se vacía al terminar cualquier callable
(`lib/serverWrites.ts`) y al entrar a Finanzas. No había datos guardados mal: basta con recargar.

## Seguimiento post-servicio

- Al entregar una orden (`changeWorkOrderStatus`), se guarda `workOrders.followUp` con `dueDay` = día hábil siguiente en hora de
  Honduras: lunes a viernes al día siguiente, sábado al lunes (domingo cerrado; el sábado sí abre).
- Estados: `pending` → `sent` (quién, cuándo y si fue automático o manual) → `done` con resultado `ok` o `problem` (con nota), o
  `dismissed` con motivo ("Sin respuesta", "No aplica: ..."). `open` es verdadero mientras está pendiente o enviado.
- Escrituras solo por el callable `updateOrderFollowUp` (recepción, gerencia y administración). Cada acción deja un evento
  INTERNO en el historial de la orden. Las reglas no cambian: la orden ya es `write: false` para el cliente.
- Dashboard, tarjeta "Seguimientos de hoy": los de hoy y los atrasados de los últimos 7 días; "Ver todos los pendientes" muestra
  los abiertos más viejos. "Enviar WhatsApp" abre el compositor de siempre (cola automática si está activa, si no wa.me) con la
  plantilla "Seguimiento post-servicio" (editable en WhatsApp → Plantillas) y lo marca enviado al enviar.
- En el detalle de la orden entregada aparece el indicador con los mismos botones. Si el cliente reportó un problema: "Agendar cita"
  o "Nueva orden".
- Órdenes entregadas antes del cambio: no se generan seguimientos retroactivos, salvo las entregadas desde el 11 nov 2026
  (`FOLLOW_UP_SINCE_DAY`), que se muestran como pendientes y se guardan al primer uso.
