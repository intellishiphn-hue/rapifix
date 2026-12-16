import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, CheckCheck, Clock, Copy, Info, Loader2, MessageCircle, Pencil, Send } from "lucide-react";
import { toast } from "sonner";
import { addDoc, collection, serverTimestamp } from "firebase/firestore";
import { formatPhoneIntl, normalizePhone, opsCol, WA_AVAILABILITY_LABELS, WA_DELIVERY_LABELS, whatsappLink, type WorkOrder } from "@rapifix/shared";
import { db, TENANT_ID } from "@/lib/firebase";
import { useAuth, useDisplayName } from "@/lib/auth/useAuth";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Field";
import { errorMessage } from "@/lib/errors";
import { enqueueWhatsAppFull, toastScheduled, trackOutbox, useOutboxDoc, useWaAuto } from "@/features/whatsapp/auto";
import { useCompany } from "@/features/companies/api";
import { cn } from "@/lib/cn";

/**
 * Mensaje de WhatsApp: el sistema lo prepara y el empleado lo revisa.
 * - Con WaSender (nube): "Enviar" de un clic. El mensaje se ve como vista previa y se puede editar si se quiere
 *   (docs/WHATSAPP-WASENDER.md). El estado (En cola, Enviado, Falló) se ve abajo y en un aviso.
 * - Con OpenWA y la computadora del taller conectada: "Enviar" lo pone en la cola (docs/WHATSAPP-AUTOMATICO.md).
 * - Si no: se abre WhatsApp con el texto listo (envío manual), que siempre queda como respaldo.
 */
export function WhatsAppComposer({
  order,
  to,
  initial,
  onSent,
  compact,
  context,
}: {
  order?: WorkOrder;
  /** Destinatario directo (cuando no hay orden, ej. cotización directa) */
  to?: { phone: string; name: string };
  initial: string;
  /** `mode`: "auto" si quedó en la cola del WhatsApp automático; "manual" si se abrió WhatsApp */
  onSent?: (mode: "auto" | "manual") => void;
  compact?: boolean;
  /** De dónde sale el mensaje (para el historial): orden, cotización, mantenimiento, cobro, cita... */
  context?: string;
}) {
  const { user, can } = useAuth();
  const myName = useDisplayName();
  // Orden de una empresa con encargado de flota: se puede mandar a él en lugar del chofer
  const company = useCompany(!to ? order?.companyId : null, can("companies.read"));
  const approver = company.data?.approverPhone ? { phone: company.data.approverPhone, name: company.data.approverName || "Encargado de flota" } : null;
  const [recipient, setRecipient] = useState<"driver" | "approver">("driver");
  const toApprover = recipient === "approver" && !!approver;
  const phone = to?.phone ?? (toApprover ? approver!.phone : order?.customer.whatsapp || order?.customer.phone || "");
  const name = to?.name ?? (toApprover ? approver!.name : order?.customer.fullName ?? "el cliente");
  const [text, setText] = useState(initial);
  useEffect(() => setText(initial), [initial]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Mensaje copiado");
    } catch {
      toast.error("No se pudo copiar");
    }
  };

  const { settings: wa, availability } = useWaAuto();
  const autoReady = availability === "ready";
  const cloud = wa.provider === "wasender" && autoReady;
  // Con WaSender la vista previa basta; el texto se edita solo si la persona lo pide.
  const [editing, setEditing] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [queuedId, setQueuedId] = useState<string | null>(null);
  const [queuing, setQueuing] = useState(false);
  const queued = useOutboxDoc(queuedId).data;
  const ctx = (context ?? (order ? "orden" : "mensaje")).slice(0, 40);

  const openManual = () => {
    window.open(whatsappLink(phone, text.trim()), "_blank", "noopener");
    // Historial de WhatsApp (no bloquea el envío si falla)
    if (user) {
      addDoc(collection(db, opsCol.messages(TENANT_ID)), {
        to: (normalizePhone(phone) || phone).slice(0, 20),
        name: name.slice(0, 120),
        body: text.trim().slice(0, 4000),
        orderId: order?.id ?? null,
        orderCode: order?.code ?? null,
        context: ctx,
        mode: "manual",
        createdBy: user.uid,
        createdByName: myName.slice(0, 120),
        at: serverTimestamp(),
      }).catch(() => undefined);
    }
    onSent?.("manual");
  };

  const sendAuto = async (hold: boolean) => {
    setQueuing(true);
    try {
      const r = await enqueueWhatsAppFull({ phone, name, body: text, context: ctx, orderId: order?.id, orderCode: order?.code, hold });
      setQueuedId(r.id);
      if (r.duplicate) toast.info(`Ese mismo mensaje ya se envió a ${name} hace menos de un minuto.`);
      else if (hold) toast.success(`Mensaje para ${name} en cola. Sale cuando encienda la computadora del taller (vence en 12 horas).`);
      else if (r.scheduledFor) toastScheduled(name, r.scheduledFor);
      else trackOutbox(r.id, name);
      onSent?.("auto");
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setQueuing(false);
    }
  };

  // "!" para ganarle al color del botón primario (clsx no fusiona clases)
  const whatsappGreen = "bg-[#1faa53]! hover:bg-[#178a43]! shadow-none";
  const disabled = !text.trim() || !phone;

  return (
    <div className="space-y-3">
      {approver && order && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-xs font-medium text-slate-500">Enviar a</span>
          <div className="flex max-w-full overflow-x-auto rounded-[10px] bg-slate-200/70 p-1">
            {([["driver", `Chofer: ${order.customer.fullName.split(" ")[0]}`], ["approver", `Encargado: ${approver.name.split(" ")[0]}`]] as const).map(([k, label]) => (
              <button key={k} type="button" onClick={() => setRecipient(k)} className={cn("whitespace-nowrap rounded-lg px-3 py-1 text-xs font-semibold", recipient === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900")}>{label}</button>
            ))}
          </div>
          <span className="text-xs text-slate-500">{order.companyName}</span>
        </div>
      )}
      {cloud && !editing ? (
        <div className="group relative">
          <div className="max-h-56 overflow-y-auto rounded-2xl bg-[#e7fbe0] p-3 pr-10 text-sm leading-relaxed text-slate-800 shadow-sm">
            <p className="whitespace-pre-wrap break-words">{text ? boldParts(text) : <span className="text-slate-400">Sin texto</span>}</p>
          </div>
          <button type="button" onClick={() => { setEditing(true); setTimeout(() => textRef.current?.focus(), 0); }}
            className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-lg bg-white/90 px-2 py-1 text-xs font-semibold text-slate-600 shadow-sm hover:text-brand-700" aria-label="Editar el mensaje">
            <Pencil className="h-3.5 w-3.5" /> Editar
          </button>
        </div>
      ) : (
        <Textarea ref={textRef} value={text} onChange={(e) => setText(e.target.value)} rows={compact ? 3 : 4} />
      )}
      <div className="flex flex-wrap gap-2">
        {autoReady ? (
          <>
            <Button className={whatsappGreen} icon={<Send className="h-4 w-4" />} disabled={disabled || (!!queued && queued.status !== "failed" && queued.status !== "cancelled")} loading={queuing} onClick={() => void sendAuto(false)}>
              {queued?.status === "sent" ? "Enviado" : "Enviar"}
            </Button>
            <Button variant="secondary" icon={<MessageCircle className="h-4 w-4" />} disabled={disabled} onClick={openManual}>Abrir WhatsApp</Button>
          </>
        ) : (
          <Button className={whatsappGreen} icon={<MessageCircle className="h-4 w-4" />} disabled={disabled} onClick={openManual}>Enviar por WhatsApp</Button>
        )}
        <Button variant="secondary" icon={<Copy className="h-4 w-4" />} onClick={() => void copy()} disabled={!text.trim()}>Copiar</Button>
      </div>
      {queued && (
        <p className="flex items-start gap-1.5 text-xs font-medium" aria-live="polite">
          {queued.status === "sent" ? <>{queued.delivery === "delivered" || queued.delivery === "read" ? <CheckCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" /> : <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />}<span className="text-emerald-700">{queued.delivery && queued.delivery !== "sent" ? WA_DELIVERY_LABELS[queued.delivery] : "Enviado"}</span></>
            : queued.status === "failed" || queued.status === "cancelled" ? <><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" /><span className="text-red-700">{queued.status === "failed" ? "Falló" : "Cancelado"}{queued.error ? `: ${queued.error}` : ""}. Puede usar "Abrir WhatsApp".</span></>
            : queued.status === "sending" ? <><Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-slate-500" /><span className="text-slate-600">Enviando…</span></>
            : <><Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" /><span className="text-slate-600">En cola{queued.error ? ` (reintentando: ${queued.error})` : ""}</span></>}
        </p>
      )}
      {wa.waAuto && !autoReady && (
        <div className="flex flex-wrap items-start gap-x-2 gap-y-1 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">WhatsApp automático no disponible: {availability === "offline" ? "la computadora del taller está apagada" : WA_AVAILABILITY_LABELS[availability].toLowerCase()}. Envíe a mano con el botón verde.</span>
          {phone && !queuedId && wa.provider === "openwa" && (
            <button type="button" disabled={disabled || queuing} onClick={() => void sendAuto(true)} className="font-semibold underline underline-offset-2 disabled:opacity-50">
              Encolar para cuando encienda
            </button>
          )}
        </div>
      )}
      <p className="text-xs text-slate-500">
        {!phone
          ? <>No hay un número de WhatsApp para {name}.</>
          : cloud
            ? <>Un clic y sale automáticamente a {name} al <span className="tabular whitespace-nowrap font-medium text-slate-700">{formatPhoneIntl(phone)}</span> desde el número del taller.</>
          : autoReady
            ? <>Se envía solo a {name} al <span className="tabular whitespace-nowrap font-medium text-slate-700">{formatPhoneIntl(phone)}</span> desde el número del taller.</>
            : <>Se abre WhatsApp con el mensaje listo para {name} al <span className="tabular whitespace-nowrap font-medium text-slate-700">{formatPhoneIntl(phone)}</span>. Solo toque enviar.</>}
      </p>
    </div>
  );
}

/** *negritas* como en WhatsApp (vista previa) */
function boldParts(text: string) {
  return text.split(/(\*[^*\n]+\*)/g).map((p, i) => (p.length > 2 && p.startsWith("*") && p.endsWith("*") ? <b key={i}>{p.slice(1, -1)}</b> : <span key={i}>{p}</span>));
}
