import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, Info } from "lucide-react";
import {
  formatOdometer, isCreditTerms, isOdometerLower, orderDueKey, paymentTermsLabel, normalizeUnit, odometerFieldLabel, STATUS_META,
  templateForStatus, templateUsesHistory, waEventForStatus, type OdometerUnit, type WorkOrder, type WorkOrderStatus,
} from "@rapifix/shared";
import { errorMessage } from "@/lib/errors";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { Field, Input, Textarea } from "@/components/ui/Field";
import { OdometerUnitSelect } from "@/components/common/OdometerUnitSelect";
import { useSettings } from "@/features/settings/api";
import { changeWorkOrderStatus } from "./api";
import { StatusBadge } from "./StatusBadge";
import { WhatsAppComposer } from "./WhatsAppComposer";
import { historyUrlForOrder, messageForStatus } from "./whatsapp";
import { useWaAutoSend } from "@/features/whatsapp/auto";
import { useAuth } from "@/lib/auth/useAuth";
import { keyLabel, useCompany } from "@/features/companies/api";

export function StatusChangeDialog({ order, to, onClose }: { order: WorkOrder; to: WorkOrderStatus | null; onClose: () => void }) {
  const { settings } = useSettings();
  const autoSend = useWaAutoSend();
  const [note, setNote] = useState("");
  const [km, setKm] = useState("");
  const orderUnit = normalizeUnit(order.mileageUnit);
  const [unit, setUnit] = useState<OdometerUnit>(orderUnit);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const { can } = useAuth();
  const company = useCompany(order.companyId, !!to && can("companies.read"));

  useEffect(() => {
    if (to) {
      setNote("");
      setKm(String(order.reception?.mileageIn ?? ""));
      setUnit(orderUnit);
      setMessage(null);
    }
  }, [to, order.reception?.mileageIn, orderUnit]);

  if (!to) return null;
  const cancelling = to === "CANCELLED";
  const delivering = to === "DELIVERED";
  const warnings: string[] = [];
  if (to === "AWAITING_QUOTE" && !order.diagnosis?.completedAt) warnings.push("El diagnóstico todavía no está marcado como completado.");
  if (to === "READY" && !order.qc?.passedAt) warnings.push("El control de calidad no ha sido aprobado.");
  // Empresa a crédito o fin de mes: entregar con saldo es lo normal (aviso informativo, no advertencia)
  const creditInfo = delivering && (order.balance ?? 0) > 0 && company.data && isCreditTerms(company.data)
    ? `A crédito (${paymentTermsLabel(company.data)}): vence el ${keyLabel(orderDueKey(company.data, Date.now()))}.`
    : null;
  if (delivering && (order.balance ?? 0) > 0 && !creditInfo) warnings.push("La orden tiene saldo pendiente.");

  const kmNum = Number(km);
  const kmInvalid = delivering && km !== "" && (!Number.isInteger(kmNum) || kmNum < 0);
  const kmLower = delivering && km !== "" && !kmInvalid && isOdometerLower(kmNum, unit, order.reception?.mileageIn ?? 0, orderUnit);

  const submit = async () => {
    if (cancelling && !note.trim()) {
      toast.error("Indique el motivo de la cancelación");
      return;
    }
    setSaving(true);
    try {
      // Solo se envían los campos con valor (Firebase convierte undefined en null)
      await changeWorkOrderStatus({
        orderId: order.id,
        toStatus: to,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(delivering && km !== "" && !kmInvalid ? { mileageOut: kmNum, mileageUnit: unit } : {}),
      });
      toast.success(`Orden ${order.code}: ${STATUS_META[to].label}`);
      const key = templateForStatus(to)?.key;
      const historial = !cancelling && key && templateUsesHistory(key) ? await historyUrlForOrder(order) : "";
      const msg = cancelling ? null : messageForStatus(order, to, settings, historial);
      const phone = order.customer.whatsapp || order.customer.phone || "";
      if (msg && !(await autoSend(waEventForStatus(to), { phone, name: order.customer.fullName, body: msg, context: "orden", orderId: order.id, orderCode: order.code }))) setMessage(msg);
      else onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (message !== null) {
    return (
      <Dialog open onClose={onClose} title="Avisar al cliente" description="Mensaje preparado según el nuevo estado. Puede editarlo antes de enviar." footer={<Button variant="ghost" onClick={onClose}>Ahora no</Button>}>
        <WhatsAppComposer order={order} initial={message} onSent={onClose} />
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title={cancelling ? "Cancelar orden" : "Cambiar estado"}
      description={`${order.code} · ${order.vehicle.make} ${order.vehicle.model}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Volver</Button>
          <Button variant={cancelling ? "danger" : "primary"} onClick={() => void submit()} loading={saving} disabled={kmInvalid}>
            {cancelling ? "Cancelar orden" : "Confirmar"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={order.status} />
          <ArrowRight className="h-4 w-4 text-slate-400" />
          <StatusBadge status={to} />
        </div>
        {creditInfo && (
          <div className="flex gap-2 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">
            <Info className="mt-0.5 h-4 w-4 shrink-0" /> {order.companyName}. {creditInfo}
          </div>
        )}
        {warnings.map((w) => (
          <div key={w} className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {w}
          </div>
        ))}
        {delivering && (
          <Field
            label={odometerFieldLabel(unit, "de salida")}
            hint={kmLower ? "Es menor que el de ingreso. Revise la lectura." : `Ingreso: ${formatOdometer(order.reception?.mileageIn ?? 0, orderUnit)}`}
            error={kmInvalid ? "Lectura no válida" : undefined}
          >
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Input type="number" inputMode="numeric" value={km} onChange={(e) => setKm(e.target.value)} />
              </div>
              <OdometerUnitSelect value={unit} onChange={setUnit} />
            </div>
          </Field>
        )}
        <Field label={cancelling ? "Motivo de la cancelación" : "Nota (opcional)"} required={cancelling}>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} placeholder={cancelling ? "Ej. el cliente decidió no reparar" : "Se guarda en el historial"} />
        </Field>
      </div>
    </Dialog>
  );
}
