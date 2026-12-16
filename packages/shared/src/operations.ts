import { z } from "zod";
import type { BaseDoc, TimestampLike } from "./types";
import { isValidPhone, PHONE_ERROR } from "./phone";
import { fromKm, odometerUnitSchema, toKm, type OdometerUnit } from "./odometer";
import { techPayDefaultSchema, type TechPayDefault } from "./techPay";

const text = (max: number) => z.string().trim().max(max, `Máximo ${max} caracteres`);
const id = z.string().min(1).max(128);

// ---------------- Agenda ----------------
export const APPOINTMENT_TYPES = ["appointment", "reception", "diagnosis", "delivery", "maintenance", "other"] as const;
export type AppointmentType = (typeof APPOINTMENT_TYPES)[number];
export const APPOINTMENT_TYPE_LABELS: Record<AppointmentType, string> = {
  appointment: "Cita",
  reception: "Recepción de vehículo",
  diagnosis: "Diagnóstico",
  delivery: "Entrega",
  maintenance: "Mantenimiento",
  other: "Otro",
};
export const APPOINTMENT_STATUSES = ["scheduled", "confirmed", "done", "no_show", "cancelled"] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];
export const APPOINTMENT_STATUS_LABELS: Record<AppointmentStatus, string> = {
  scheduled: "Agendada",
  confirmed: "Confirmada",
  done: "Atendida",
  no_show: "No se presentó",
  cancelled: "Cancelada",
};

export interface Appointment extends BaseDoc {
  type: AppointmentType;
  status: AppointmentStatus;
  start: TimestampLike;
  end: TimestampLike;
  durationMin: number;
  /** "YYYY-MM-DD" en hora de Honduras, para consultas por día */
  dayKey: string;
  customerId: string | null;
  customerName: string;
  phone: string;
  vehicleId: string | null;
  vehicleLabel: string;
  plate: string;
  workOrderId: string | null;
  workOrderCode: string | null;
  maintenanceId: string | null;
  technicianId: string | null;
  technicianName: string;
  notes: string;
  reminderSentAt?: TimestampLike | null;
  confirmationSentAt?: TimestampLike | null;
  /** "web": la pidió el cliente desde /agendar (sin vincular a cliente ni vehículo) */
  source?: "web";
  /** motivo elegido en la web (ver WEB_REASONS) */
  webReason?: string;
}

export const saveAppointmentSchema = z.object({
  appointmentId: id.nullish(),
  type: z.enum(APPOINTMENT_TYPES),
  /** epoch ms */
  start: z.number().int().min(0),
  durationMin: z.number().int().min(10, "Mínimo 10 minutos").max(12 * 60),
  customerId: id.nullish(),
  /** para clientes que aún no están registrados */
  customerName: text(120),
  phone: text(30),
  vehicleId: id.nullish(),
  workOrderId: id.nullish(),
  maintenanceId: id.nullish(),
  technicianId: id.nullish(),
  notes: text(1000),
});
export type SaveAppointmentInput = z.infer<typeof saveAppointmentSchema>;

export const appointmentStatusSchema = z.object({
  appointmentId: id,
  status: z.enum(APPOINTMENT_STATUSES).nullish(),
  /** marca que se envió por WhatsApp la confirmación o el recordatorio */
  sent: z.enum(["confirmation", "reminder"]).nullish(),
});

// ---------------- Mantenimiento ----------------
export const MAINTENANCE_STATUSES = ["upcoming", "due", "overdue", "done", "cancelled"] as const;
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];
export const MAINTENANCE_STATUS_LABELS: Record<MaintenanceStatus, string> = {
  upcoming: "Programado",
  due: "Próximo",
  overdue: "Vencido",
  done: "Realizado",
  cancelled: "Descartado",
};
/** Se considera "próximo" cuando faltan estos días o kilómetros */
export const MAINTENANCE_DUE_DAYS = 15;
export const MAINTENANCE_DUE_KM = 500;

export interface Maintenance extends BaseDoc {
  vehicleId: string;
  customerId: string;
  customerName: string;
  phone: string;
  vehicleLabel: string;
  plate: string;
  serviceId: string | null;
  serviceName: string;
  lastDate: TimestampLike | null;
  lastMileage: number;
  intervalDays: number; // 0 = no aplica
  intervalKm: number; // 0 = no aplica
  nextDate: TimestampLike | null;
  nextMileage: number | null;
  /** Unidad de lastMileage / nextMileage / estimatedMileage ("km" si no existe). intervalKm siempre en km */
  odometerUnit?: OdometerUnit | null;
  /** Fecha estimada en que le toca (la primera entre la fecha y los km estimados). La recalcula el servidor cada día */
  dueDate?: TimestampLike | null;
  /** Kilometraje estimado hoy según lo que maneja el cliente */
  estimatedMileage?: number | null;
  kmPerDay?: number;
  kmSource?: "history" | "default";
  status: MaintenanceStatus;
  source: "order" | "manual";
  workOrderId: string | null;
  workOrderCode: string | null;
  reminderSentAt: TimestampLike | null;
  appointmentId: string | null;
  notes: string;
  doneAt: TimestampLike | null;
}

export const saveMaintenanceSchema = z.object({
  maintenanceId: id.nullish(),
  vehicleId: id,
  serviceId: id.nullish(),
  serviceName: text(120).min(2, "Indique el servicio"),
  /** epoch ms, fecha del último servicio */
  lastDate: z.number().int().min(0).nullish(),
  lastMileage: z.number().int().min(0).max(5_000_000),
  /** Unidad de lastMileage (si falta, la del vehículo) */
  odometerUnit: odometerUnitSchema.nullish(),
  intervalDays: z.number().int().min(0).max(3650),
  intervalKm: z.number().int().min(0).max(500_000),
  notes: text(500),
}).refine((v) => v.intervalDays > 0 || v.intervalKm > 0, { message: "Indique cada cuántos días o kilómetros" });
export type SaveMaintenanceInput = z.infer<typeof saveMaintenanceSchema>;

export const maintenanceActionSchema = z.object({
  maintenanceId: id,
  action: z.enum(["done", "cancel", "reminder_sent", "reopen"]),
});

// ---------------- Personal / técnicos ----------------
export interface EmployeeProfile {
  /** uid del usuario del panel; en un empleado sin acceso, un id generado (sin usuario de Auth) */
  id: string;
  displayName: string;
  role: string;
  phone: string;
  specialty: string;
  color: string; // color en la agenda
  active: boolean;
  /**
   * Pago por trabajo por defecto. NO se guarda en employees/ (lo lee todo el personal): vive en
   * employeePay/{id}, que solo leen administración y gerencia; la interfaz lo une al perfil.
   */
  techPay?: TechPayDefault | null;
  updatedAt?: TimestampLike;
}

export const EMPLOYEE_COLORS = ["#2563eb", "#16a34a", "#dc2626", "#9333ea", "#ea580c", "#0891b2", "#ca8a04", "#db2777"] as const;

export const saveEmployeeSchema = z.object({
  uid: id,
  phone: text(30).refine((v) => v === "" || isValidPhone(v), PHONE_ERROR),
  specialty: text(80),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Color no válido"),
  /** pago por trabajo por defecto (si no viene, no se cambia) */
  techPay: techPayDefaultSchema.nullish(),
});

/** "YYYY-MM-DD" en hora de Honduras (UTC-6, sin horario de verano). */
export function hnDayKey(d: Date | number): string {
  const ms = typeof d === "number" ? d : d.getTime();
  return new Date(ms - 6 * 3600 * 1000).toISOString().slice(0, 10);
}

// ---------------- Historial de WhatsApp ----------------
export interface MessageLog {
  id: string;
  to: string;
  name: string;
  body: string;
  orderId: string | null;
  orderCode: string | null;
  /** de dónde salió: orden, cotización, mantenimiento, cobro, cita... */
  context: string;
  /** manual = se abrió WhatsApp con el mensaje listo (el envío lo confirma la persona) */
  /** auto = lo envía solo la computadora del taller (cola waOutbox, mismo id) */
  mode: "manual" | "auto";
  /** solo en modo auto: queued, sending, sent, failed, cancelled */
  status?: "queued" | "sending" | "sent" | "failed" | "cancelled";
  error?: string | null;
  /** proveedor del envío automático (openwa o wasender) */
  provider?: string;
  /** estado de entrega del webhook de WaSender (opcional) */
  delivery?: "sent" | "delivered" | "read" | "failed" | null;
  createdBy: string;
  createdByName: string;
  at: TimestampLike;
}

// ---------------- Cálculo de mantenimiento (km / millas) ----------------
const MS_DAY = 86_400_000;

/**
 * Estado de un mantenimiento: toca por fecha o por distancia, lo que llegue primero.
 * `nextMileage` está en la unidad del mantenimiento (`unit`); la lectura puede venir en otra
 * unidad. La distancia de hoy se estima con los km por día del cliente. El resultado
 * `estimatedMileage` sale en la unidad del mantenimiento.
 */
export function evaluateMaintenanceReading(
  m: { nextDateMs: number | null; nextMileage: number | null; unit?: OdometerUnit | null },
  reading: { mileage: number; unit?: OdometerUnit | null; atMs: number },
  kmPerDay: number,
  now = Date.now(),
): { status: MaintenanceStatus; estimatedMileage: number; dueMs: number | null } {
  const readingKm = toKm(reading.mileage, reading.unit);
  const estimatedKm = readingKm + kmPerDay * Math.max(0, (now - reading.atMs) / MS_DAY);
  const nextKm = m.nextMileage != null ? toKm(m.nextMileage, m.unit) : null;
  const kmDueMs = nextKm != null && kmPerDay > 0 ? reading.atMs + ((nextKm - readingKm) / kmPerDay) * MS_DAY : null;
  const candidates = [m.nextDateMs, kmDueMs].filter((x): x is number => x != null);
  const dueMs = candidates.length ? Math.min(...candidates) : null;
  let status: MaintenanceStatus = "upcoming";
  if (dueMs != null && dueMs < now) status = "overdue";
  else if (dueMs != null && dueMs - now <= MAINTENANCE_DUE_DAYS * MS_DAY) status = "due";
  return { status, estimatedMileage: Math.round(fromKm(estimatedKm, m.unit)), dueMs };
}
