import { useState } from "react";
import { toast } from "sonner";
import { STATUS_META, templateForStatus, waEventForStatus, templateUsesHistory, type WorkOrder, type WorkOrderStatus } from "@rapifix/shared";
import { useAuth } from "@/lib/auth/useAuth";
import { errorMessage } from "@/lib/errors";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { useSettings } from "@/features/settings/api";
import { changeWorkOrderStatus } from "./api";
import { StatusChangeDialog } from "./StatusChangeDialog";
import { WhatsAppComposer } from "./WhatsAppComposer";
import { historyUrlForOrder, messageForStatus } from "./whatsapp";
import { useWaAutoSend } from "@/features/whatsapp/auto";

const NEEDS_FORM: WorkOrderStatus[] = ["DELIVERED", "CANCELLED"];

/**
 * Cambio de estado en un toque. Solo Entregado y Cancelado abren un formulario
 * (kilometraje de salida / motivo). Recepción y administración ven después el
 * mensaje de WhatsApp sugerido; el técnico no, para no interrumpirlo.
 */
export function useStatusChange() {
  const { role } = useAuth();
  const { settings } = useSettings();
  const [form, setForm] = useState<{ order: WorkOrder; to: WorkOrderStatus } | null>(null);
  const [message, setMessage] = useState<{ order: WorkOrder; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const autoSend = useWaAutoSend();
  const desk = role === "admin" || role === "manager" || role === "reception";

  const change = async (order: WorkOrder, to: WorkOrderStatus) => {
    if (to === order.status || busyId) return;
    if (NEEDS_FORM.includes(to)) {
      setForm({ order, to });
      return;
    }
    setBusyId(order.id);
    try {
      await changeWorkOrderStatus({ orderId: order.id, toStatus: to });
      toast.success(`${order.code}: ${STATUS_META[to].label}`);
      // Listo y entrega llevan al final el link del historial (si está activo)
      const key = templateForStatus(to)?.key;
      const historial = desk && key && templateUsesHistory(key) ? await historyUrlForOrder(order) : "";
      const text = desk ? messageForStatus(order, to, settings, historial) : null;
      // Si el aviso automático de este evento está activo (Ajustes > WhatsApp) sale solo; si no, se abre el mensaje.
      const phone = order.customer.whatsapp || order.customer.phone || "";
      if (text && !(await autoSend(waEventForStatus(to), { phone, name: order.customer.fullName, body: text, context: "orden", orderId: order.id, orderCode: order.code }))) {
        setMessage({ order, text });
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const element = (
    <>
      {form && <StatusChangeDialog order={form.order} to={form.to} onClose={() => setForm(null)} />}
      {message && (
        <Dialog
          open
          onClose={() => setMessage(null)}
          title="¿Avisar al cliente?"
          description={`${message.order.customer.fullName} · ${message.order.code}`}
          footer={<Button variant="ghost" onClick={() => setMessage(null)}>Ahora no</Button>}
        >
          <WhatsAppComposer order={message.order} initial={message.text} onSent={() => setMessage(null)} />
        </Dialog>
      )}
    </>
  );

  return { change, element, busyId };
}
