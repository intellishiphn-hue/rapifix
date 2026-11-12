import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { CheckCircle2, ClipboardCheck, FilePlus2, MessageCircle } from "lucide-react";
import {
  FOLLOW_UP_DISMISS_REASONS, renderTemplate, templateBody, templateUsesHistory,
  type FollowUpResult, type WorkOrder, type WorkshopSettings,
} from "@rapifix/shared";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input, Textarea } from "@/components/ui/Field";
import { useSettings } from "@/features/settings/api";
import { WhatsAppComposer } from "@/features/work-orders/WhatsAppComposer";
import { orderVars, useOrderHistoryUrl } from "@/features/work-orders/whatsapp";
import { ScheduleButton } from "@/features/agenda/AppointmentDialog";
import { updateOrderFollowUp } from "./api";

const GREEN = "bg-[#1faa53] hover:bg-[#178a43]";

/** "jueves 13 de noviembre" de un día "YYYY-MM-DD" */
export function dayLabel(dayKey: string, opts: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long" }): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  return new Intl.DateTimeFormat("es-HN", { ...opts, timeZone: "UTC" }).format(new Date(Date.UTC(y!, m! - 1, d!, 12)));
}

/** Mensaje de la plantilla "Seguimiento post-servicio" para la orden. */
export function followUpMessage(order: WorkOrder, settings: WorkshopSettings, historial: string, servicio: string): string {
  return renderTemplate(templateBody("seguimiento"), { ...orderVars(order, settings, historial), servicio });
}

function Composer({ order, servicio, onDone }: { order: WorkOrder; servicio: string; onDone: () => void }) {
  const { settings } = useSettings();
  const historial = useOrderHistoryUrl(templateUsesHistory("seguimiento") ? order : null);
  return (
    <WhatsAppComposer
      order={order}
      context="seguimiento"
      initial={followUpMessage(order, settings, historial, servicio)}
      onSent={(mode) => {
        // Se marca enviado solo (con WhatsApp automático: en cola; manual: se abrió WhatsApp)
        updateOrderFollowUp({ orderId: order.id, action: "sent", via: mode })
          .then(() => toast.success("Seguimiento marcado como enviado. Cuando el cliente responda, registre lo que dijo."))
          .catch((err) => toast.error(errorMessage(err)));
        onDone();
      }}
    />
  );
}

/** Botón verde "Enviar WhatsApp": abre el compositor con la plantilla llena. */
export function SendFollowUpButton({ order, servicio, label = "Enviar WhatsApp", size = "sm", variant = "green", className }: {
  order: WorkOrder;
  servicio: string;
  label?: string;
  size?: "sm" | "md";
  variant?: "green" | "secondary";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const phone = order.customer.whatsapp || order.customer.phone;
  return (
    <>
      <Button
        size={size} variant={variant === "green" ? "primary" : "secondary"} className={cn(variant === "green" && GREEN, className)}
        icon={<MessageCircle className="h-4 w-4" />} disabled={!phone} title={phone ? undefined : "El cliente no tiene teléfono"}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Seguimiento post-servicio" description={`${order.customer.fullName} · ${order.code}`}>
        {open && <Composer order={order} servicio={servicio} onDone={() => setOpen(false)} />}
      </Dialog>
    </>
  );
}

type Choice = FollowUpResult | "noAnswer" | "notApplicable";
const CHOICES: Array<{ value: Choice; label: string; hint: string }> = [
  { value: "ok", label: "Todo bien", hint: "El cliente dice que el vehículo funciona bien." },
  { value: "problem", label: "Reportó un problema", hint: "Anote qué dijo. Después puede agendarle cita o abrir una orden." },
  { value: "noAnswer", label: FOLLOW_UP_DISMISS_REASONS[0], hint: "No contestó. Se cierra el seguimiento." },
  { value: "notApplicable", label: FOLLOW_UP_DISMISS_REASONS[1], hint: "No corresponde escribirle (por ejemplo, ya habló con el taller)." },
];

/** Opciones cuando el cliente reportó un problema: agendar cita o abrir una orden nueva. */
export function ProblemNextSteps({ order, size = "sm" }: { order: WorkOrder; size?: "sm" | "md" }) {
  return (
    <div className="flex flex-wrap gap-2">
      <ScheduleButton
        size={size}
        label="Agendar cita"
        preset={{
          type: "appointment",
          customerId: order.customerId,
          customerName: order.customer.fullName,
          phone: order.customer.whatsapp || order.customer.phone,
          vehicleId: order.vehicleId,
          vehicleLabel: `${order.vehicle.make} ${order.vehicle.model} ${order.vehicle.year ?? ""}`.trim(),
          plate: order.vehicle.plate,
          workOrderId: order.id,
          workOrderCode: order.code,
        }}
      />
      <Link to={`/ordenes/nueva?vehiculo=${order.vehicleId}`}>
        <Button size={size} variant="secondary" icon={<FilePlus2 className="h-4 w-4" />}>Nueva orden</Button>
      </Link>
    </div>
  );
}

/** "Registrar respuesta": todo bien, reportó un problema (con nota), sin respuesta o no aplica. */
export function FollowUpResultButton({ order, label = "Registrar respuesta", size = "sm", variant = "secondary", onOpen }: {
  order: WorkOrder;
  label?: string;
  size?: "sm" | "md";
  variant?: "primary" | "secondary";
  /** Si se pasa, quien llama muestra el diálogo (para que no se cierre cuando la fila desaparece de la lista) */
  onOpen?: (order: WorkOrder) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size={size} variant={variant} icon={<ClipboardCheck className="h-4 w-4" />} onClick={() => (onOpen ? onOpen(order) : setOpen(true))}>{label}</Button>
      {!onOpen && <FollowUpResultDialog order={order} open={open} onClose={() => setOpen(false)} />}
    </>
  );
}

export function FollowUpResultDialog({ order, open, onClose }: { order: WorkOrder; open: boolean; onClose: () => void }) {
  const [choice, setChoice] = useState<Choice>("ok");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problemSaved, setProblemSaved] = useState(false);

  const close = () => {
    onClose();
    setProblemSaved(false);
    setChoice("ok");
    setNote("");
  };

  const save = async () => {
    setBusy(true);
    try {
      if (choice === "ok" || choice === "problem") {
        await updateOrderFollowUp({ orderId: order.id, action: "result", result: choice, ...(note.trim() ? { note: note.trim() } : {}) });
      } else {
        const reason = choice === "noAnswer" ? FOLLOW_UP_DISMISS_REASONS[0] : note.trim() ? `${FOLLOW_UP_DISMISS_REASONS[1]}: ${note.trim()}` : FOLLOW_UP_DISMISS_REASONS[1];
        await updateOrderFollowUp({ orderId: order.id, action: "dismiss", reason: reason.slice(0, 200) });
      }
      if (choice === "problem") {
        setProblemSaved(true);
        toast.success("Quedó registrado el problema que reportó el cliente.");
      } else {
        toast.success(choice === "ok" ? "Listo: el cliente reporta que todo está bien." : "Seguimiento cerrado.");
        close();
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog
        open={open}
        onClose={close}
        title={problemSaved ? "¿Qué sigue?" : "¿Qué respondió el cliente?"}
        description={`${order.customer.fullName} · ${order.vehicle.make} ${order.vehicle.model} · ${order.code}`}
        footer={problemSaved
          ? <Button variant="secondary" onClick={close}>Listo</Button>
          : <><Button variant="secondary" onClick={close}>Cancelar</Button><Button loading={busy} disabled={choice === "problem" && !note.trim()} onClick={() => void save()}>Guardar</Button></>}
      >
        {problemSaved ? (
          <div className="space-y-3 text-sm">
            <p className="flex items-start gap-2 text-slate-700"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />Quedó anotado en el historial interno de la orden. Si el cliente necesita volver, agéndele una cita o abra una orden nueva para su vehículo.</p>
            <ProblemNextSteps order={order} size="md" />
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
              {CHOICES.map((c) => (
                <button
                  key={c.value} type="button" role="radio" aria-checked={choice === c.value} onClick={() => setChoice(c.value)}
                  className={cn(
                    "rounded-xl border p-3 text-left text-sm transition",
                    choice === c.value ? (c.value === "problem" ? "border-amber-400 bg-amber-50 ring-1 ring-amber-300" : "border-brand-400 bg-brand-50 ring-1 ring-brand-300") : "border-slate-200 hover:bg-slate-50",
                  )}
                >
                  <span className="block font-semibold text-slate-900">{c.label}</span>
                  <span className="mt-0.5 block text-xs text-slate-500">{c.hint}</span>
                </button>
              ))}
            </div>
            {(choice === "problem" || choice === "ok") && (
              <label className="block text-sm">
                <span className="text-xs font-medium text-slate-600">{choice === "problem" ? "¿Qué problema reporta? (obligatorio)" : "Nota (opcional)"}</span>
                <Textarea rows={3} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={choice === "problem" ? "Ej.: sigue sonando la suspensión delantera al pasar túmulos" : ""} className="mt-1" />
              </label>
            )}
            {choice === "notApplicable" && (
              <label className="block text-sm">
                <span className="text-xs font-medium text-slate-600">Motivo (opcional)</span>
                <Input value={note} maxLength={150} onChange={(e) => setNote(e.target.value)} placeholder="Ej.: el cliente vino en persona" className="mt-1" />
              </label>
            )}
            <p className="text-xs text-slate-500">Queda en el historial interno de la orden. El cliente no lo ve.</p>
          </div>
        )}
      </Dialog>
    </>
  );
}
