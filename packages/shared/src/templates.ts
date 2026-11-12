import type { WorkOrderStatus } from "./workOrderStatus";

export const TEMPLATE_VARIABLES = ["cliente", "vehiculo", "placa", "orden", "total", "link", "historial", "taller", "servicio", "ultimo", "fecha", "sellos", "plan"] as const;
export type TemplateVars = Partial<Record<(typeof TEMPLATE_VARIABLES)[number], string>>;

/** Reemplaza {{variable}} por su valor. Variables vacías se quitan limpiamente. */
export function renderTemplate(body: string, vars: TemplateVars): string {
  // Si no hay link, se quita también la frase que lo introduce ("...aquí: {{link}}"). Igual con {{historial}}.
  let src = vars.link ? body : body.replace(/[^.!?\n]*:\s*\{\{\s*link\s*\}\}/g, "");
  if (!vars.historial) src = src.replace(/[^.!?\n]*:\s*\{\{\s*historial\s*\}\}/g, "");
  return src
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => (vars as Record<string, string | undefined>)[k] ?? "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]*\n[ \t]*\n+/g, "\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface DefaultTemplate {
  key: string;
  name: string;
  body: string;
  status?: WorkOrderStatus;
}

/** Frase que presenta el link del historial ("Mi historial RAPIFIX") en los avisos de la orden. */
export const HISTORY_LINE_TEXT = "Aquí puede ver todo el historial de su vehículo:";
/**
 * Avisos de la orden que llevan el link del historial al final: vehículo listo y agradecimiento (entrega).
 * Si el taller editó la plantilla y no puso {{historial}}, la línea se agrega al final (ver withHistoryLine).
 */
export const HISTORY_LINE_TEMPLATES = ["listo", "entregado"] as const;

/** Plantillas iniciales (editables desde Configuración en la Fase 6). */
const FIRMA = "Gracias por su preferencia en *{{taller}}* 🚗";

export const DEFAULT_TEMPLATES: DefaultTemplate[] = [
  { key: "recibido", name: "Vehículo recibido", status: "RECEIVED", body: `¡Hola {{cliente}}! 👋\n\nRecibimos su vehículo: *{{vehiculo}}* (placa {{placa}})\n(Orden {{orden}})\n\nAquí puede ver las fotos y el detalle de cómo lo recibimos, y seguir el avance de la reparación: {{link}}\n\nLe mantendremos informado.\n\n${FIRMA}` },
  { key: "inspeccion", name: "Inspección completada", status: "INSPECTION", body: `¡Hola {{cliente}}! 🔎\n\nYa realizamos la inspección inicial de su *{{vehiculo}}*.\n(Orden {{orden}})\n\nSeguimos con el diagnóstico.\nAvance: {{link}}\n\n${FIRMA}` },
  { key: "diagnostico", name: "Diagnóstico listo", status: "AWAITING_QUOTE", body: `¡Hola {{cliente}}! 🧰\n\nEl diagnóstico de su *{{vehiculo}}* está listo.\n(Orden {{orden}})\n\nEn breve le enviamos la cotización.\nDetalles: {{link}}\n\n${FIRMA}` },
  { key: "cotizacion_enviada", name: "Cotización enviada", status: "QUOTE_SENT", body: `¡Hola {{cliente}}! 🏁\n\nLe enviamos la cotización de su vehículo: *{{vehiculo}}*\n(Orden {{orden}})\n\n*El total es de {{total}}*\n\nPuede revisarla y aprobarla aquí: {{link}}\n\n${FIRMA}` },
  { key: "cotizacion_directa", name: "Cotización (sin orden)", body: `¡Hola {{cliente}}! 🏁\n\nLe enviamos la cotización para su vehículo: *{{vehiculo}}*\n(Cotización {{orden}})\n\n*El total es de {{total}}*\n\nPuede revisarla y aprobarla aquí: {{link}}\n\n${FIRMA}` },
  { key: "cotizacion_aprobada", name: "Cotización aprobada", status: "APPROVED", body: `¡Hola {{cliente}}! ✅\n\nGracias por aprobar la cotización de su *{{vehiculo}}*.\n(Orden {{orden}})\n\nYa programamos el trabajo.\nAvance: {{link}}\n\n${FIRMA}` },
  { key: "reparacion", name: "Reparación iniciada", status: "IN_REPAIR", body: `¡Hola {{cliente}}! 🔧\n\nIniciamos la reparación de su *{{vehiculo}}*.\n(Orden {{orden}})\n\nPuede seguir el avance aquí: {{link}}\n\n${FIRMA}` },
  { key: "repuesto", name: "Esperando repuesto", status: "WAITING_PARTS", body: `¡Hola {{cliente}}! 📦\n\nEstamos esperando un repuesto para continuar con su *{{vehiculo}}*.\n(Orden {{orden}})\n\nLe avisamos apenas llegue.\nAvance: {{link}}\n\n${FIRMA}` },
  { key: "calidad", name: "Control de calidad", status: "QUALITY_CONTROL", body: `¡Hola {{cliente}}! 🔍\n\nSu *{{vehiculo}}* está en control de calidad, el último paso antes de la entrega.\n(Orden {{orden}})\n\nAvance: {{link}}\n\n${FIRMA}` },
  { key: "listo", name: "Vehículo listo", status: "READY", body: `¡Hola {{cliente}}! 🎉\n\n¡Su *{{vehiculo}}* ya está listo para ser retirado!\n(Orden {{orden}})\n\n*Total: {{total}}*\n\nPuede consultar los detalles aquí: {{link}}\n\n${HISTORY_LINE_TEXT} {{historial}}\n\n${FIRMA}` },
  { key: "entregado", name: "Agradecimiento", status: "DELIVERED", body: `¡Muchas gracias {{cliente}}! 🙌\n\nFue un gusto atender su *{{vehiculo}}*.\n(Orden {{orden}})\n\nCualquier cosa, estamos para servirle.\n\n${HISTORY_LINE_TEXT} {{historial}}\n\n${FIRMA}` },
  { key: "recordatorio_entrega", name: "Recordatorio de entrega", body: `¡Hola {{cliente}}! 🚗\n\nLe recordamos que su *{{vehiculo}}* está listo para retirar.\n(Orden {{orden}})\n\n${FIRMA}` },
  { key: "pendiente_retiro", name: "Vehículo pendiente de retiro", body: `¡Hola {{cliente}}! 🚗\n\nSu *{{vehiculo}}* sigue en nuestras instalaciones esperando ser retirado.\n(Orden {{orden}})\n\n¿Cuándo nos visita?\n\n${FIRMA}` },
  { key: "cita_confirmacion", name: "Cita agendada", body: `¡Hola {{cliente}}! 📅\n\nSu cita en *{{taller}}* quedó agendada para *{{fecha}}*.\nVehículo: *{{vehiculo}}* (placa {{placa}})\n\n¿Nos confirma su asistencia?\n\n${FIRMA}` },
  { key: "cita_recordatorio", name: "Recordatorio de cita", body: `¡Hola {{cliente}}! 📅\n\nLe recordamos su cita en *{{taller}}* *{{fecha}}*.\nVehículo: *{{vehiculo}}* (placa {{placa}})\n\nSi necesita cambiar la hora, respóndanos este mensaje.\n\n${FIRMA}` },
  { key: "mantenimiento", name: "Mantenimiento próximo", body: `¡Hola {{cliente}}! 🔧\n\nSegún nuestros registros, es posible que a su *{{vehiculo}}* (placa {{placa}}) ya le toque *{{servicio}}*.\n{{ultimo}}\n\n¿Le agendamos una cita? Solo responda este mensaje.\n\n${FIRMA}` },
  { key: "carwashReady", name: "Carwash: vehículo listo (por pagar)", body: `¡Hola {{cliente}}!\n\nSu vehículo placa *{{placa}}* ya está listo en nuestro carwash.\n*Total: {{total}}*\n\nPuede pagar aquí con tarjeta o subir su comprobante de transferencia: {{link}}\n\n{{sellos}}\n\n${FIRMA}` },
  { key: "carwashReadyPaid", name: "Carwash: vehículo listo (ya pagado)", body: `¡Hola {{cliente}}!\n\nSu vehículo placa *{{placa}}* ya está listo en nuestro carwash. Puede pasar a retirarlo cuando guste.\n\n{{sellos}}\n\nVea el detalle de su lavado y sus sellos aquí: {{link}}\n\n${FIRMA}` },
  { key: "carwashMembershipExpiring", name: "Carwash: membresía por vencer", body: `¡Hola {{cliente}}!\n\nLe recordamos que su membresía *{{plan}}* del carwash (placa {{placa}}) vence el *{{fecha}}*.\n\nRenueve para seguir disfrutando sus lavados. Solo responda este mensaje.\n\n${FIRMA}` },
  {
    key: "seguimiento",
    name: "Seguimiento post-servicio",
    body: "Buen día, {{cliente}}. Le saludamos de *{{taller}}*.\n\nQueremos saber cómo se ha sentido su *{{vehiculo}}* (placa {{placa}}) después del servicio que le realizamos. ¿Todo está funcionando bien?\n\nSi nota cualquier detalle, con gusto le atendemos. Estamos a la orden para lo que necesite.",
  },
  { key: "pago_pendiente", name: "Pago pendiente", body: `¡Hola {{cliente}}! 🧾\n\nLe recordamos que la orden *{{orden}}* de su *{{vehiculo}}* tiene un saldo pendiente de *{{total}}*.\n\n${FIRMA}` },
];

// Textos editados por el taller (Configuración de WhatsApp). Se cargan al iniciar sesión.
let overrides: Record<string, string> = {};
export function setTemplateOverrides(map: Record<string, string> | null | undefined) {
  overrides = { ...(map ?? {}) };
}
/** Texto vigente de una plantilla: el editado por el taller o el de fábrica. */
export function templateBody(key: string): string {
  const custom = overrides[key];
  if (custom && custom.trim()) return custom;
  return DEFAULT_TEMPLATES.find((t) => t.key === key)?.body ?? "";
}
export function isTemplateCustomized(key: string): boolean {
  return !!overrides[key]?.trim();
}

/** La plantilla fue editada por el taller y no incluye {{link}} (el mensaje saldrá sin link). */
export function templateMissingLink(key: string): boolean {
  return isTemplateCustomized(key) && !/\{\{\s*link\s*\}\}/.test(templateBody(key));
}

/**
 * Texto del aviso "carro listo" del carwash. Por pagar: carwashReady (con el link para pagar).
 * Ya pagado: carwashReadyPaid; si el taller editó solo carwashReady, se respeta su texto.
 */
export function carwashReadyBody(paid: boolean): string {
  if (!paid) return templateBody("carwashReady");
  if (isTemplateCustomized("carwashReadyPaid") || !isTemplateCustomized("carwashReady")) return templateBody("carwashReadyPaid");
  return templateBody("carwashReady");
}

export function templateForStatus(status: WorkOrderStatus): DefaultTemplate | undefined {
  const t = DEFAULT_TEMPLATES.find((x) => x.status === status);
  return t ? { ...t, body: templateBody(t.key) } : undefined;
}

/** Variables que acepta cada plantilla (para el editor) */
export const TEMPLATE_VARIABLE_LABELS: Record<(typeof TEMPLATE_VARIABLES)[number], string> = {
  cliente: "Nombre del cliente",
  vehiculo: "Vehículo",
  placa: "Placa",
  orden: "Número de orden o cotización",
  total: "Total o saldo",
  link: "Link del cliente",
  historial: "Link del historial del cliente (solo si está activo)",
  taller: "Nombre del taller",
  servicio: "Servicio (mantenimiento, o el principal de la orden en el seguimiento)",
  ultimo: "Último servicio (mantenimiento)",
  fecha: "Fecha (cita o vencimiento)",
  sellos: "Sellos de lealtad (carwash)",
  plan: "Plan de membresía (carwash)",
};

const HAS_HISTORY_VAR = /\{\{\s*historial\s*\}\}/;

/** ¿La plantilla necesita el link del historial? (para no buscarlo si no se usa) */
export function templateUsesHistory(key: string): boolean {
  return (HISTORY_LINE_TEMPLATES as readonly string[]).includes(key) || HAS_HISTORY_VAR.test(templateBody(key));
}

/**
 * Agrega al final "Aquí puede ver todo el historial de su vehículo: {link}" a los avisos de listo y entrega
 * cuando el historial está activo (`url` no vacío) y la plantilla del taller no lo trae ya
 * (con {{historial}} o con el mismo link escrito). Sin historial activo devuelve el texto tal cual.
 */
export function withHistoryLine(key: string, body: string, rendered: string, url: string | null | undefined): string {
  if (!url || !(HISTORY_LINE_TEMPLATES as readonly string[]).includes(key)) return rendered;
  if (HAS_HISTORY_VAR.test(body) || rendered.includes(url)) return rendered;
  return `${rendered.trimEnd()}\n\n${HISTORY_LINE_TEXT} ${url}`;
}
