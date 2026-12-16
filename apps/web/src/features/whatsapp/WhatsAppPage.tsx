import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Eye, History, Info, MessageCircle, RotateCcw, Save, Search, X } from "lucide-react";
import {
  DEFAULT_TEMPLATES, formatMoney, formatPhone, normalizeText, renderTemplate, TEMPLATE_VARIABLE_LABELS, TEMPLATE_VARIABLES,
  WA_AVAILABILITY_LABELS, WA_OUTBOX_STATUS_LABELS, type DefaultTemplate, type WaOutbox, type WaOutboxStatus,
} from "@rapifix/shared";
import { useAuth } from "@/lib/auth/useAuth";
import { errorMessage } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import { PageHeader } from "@/components/common/PageHeader";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Textarea } from "@/components/ui/Field";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/Feedback";
import { Tabs } from "@/components/ui/Tabs";
import { useSettings } from "@/features/settings/api";
import { saveTemplate, useMessageLog, useTemplateOverrides } from "./api";
import { cancelWhatsApp, retryWhatsApp, useOutbox, useWaAuto } from "./auto";

type Tab = "history" | "queue" | "templates";

const STATUS_TONE: Record<WaOutboxStatus, "gray" | "blue" | "green" | "red" | "amber"> = {
  queued: "amber", sending: "blue", sent: "green", failed: "red", cancelled: "gray",
};

const SAMPLE = (taller: string) => ({
  cliente: "Juan",
  vehiculo: "Toyota Hilux 2021",
  placa: "HAB 1234",
  orden: "OT-1024",
  total: formatMoney(1955_00),
  link: `${window.location.origin}/orden/ABCD2345EF`,
  historial: `${window.location.origin}/historial/ABCDEFGHJKMNPQRSTUVWXYZ2`,
  taller,
  servicio: "su cambio de aceite",
  ultimo: "Su último servicio con nosotros fue el 5 jun 2026 a los 80,000 km.",
  fecha: "15 oct 2026",
  sellos: "Tarjeta de lealtad: 7 de 10 sellos. Le faltan 3 para un lavado gratis.",
  plan: "Lavado ilimitado turismo",
});

/** Muestra *negritas* como en WhatsApp */
function WhatsAppPreview({ text }: { text: string }) {
  const parts = text.split(/(\*[^*\n]+\*)/g);
  return (
    <div className="rounded-2xl bg-[#e7fbe0] p-3 text-sm leading-relaxed text-slate-800 shadow-sm">
      <p className="whitespace-pre-wrap break-words">
        {parts.map((p, i) => (p.startsWith("*") && p.endsWith("*") && p.length > 2 ? <b key={i}>{p.slice(1, -1)}</b> : <span key={i}>{p}</span>))}
      </p>
    </div>
  );
}

function TemplateEditor({ t, saved, canEdit, taller }: { t: DefaultTemplate; saved: string | undefined; canEdit: boolean; taller: string }) {
  const { user } = useAuth();
  const current = saved?.trim() ? saved : t.body;
  const [text, setText] = useState(current);
  const [busy, setBusy] = useState(false);
  const dirty = text !== current;
  const customized = !!saved?.trim();

  const save = async (value: string) => {
    if (!user) return;
    setBusy(true);
    try {
      await saveTemplate(t.key, value, user.uid);
      toast.success(value ? "Plantilla guardada" : "Se restauró el texto original");
      if (!value) setText(t.body);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const insert = (v: string) => setText((x) => `${x}{{${v}}}`);

  return (
    <div className="grid gap-4 p-5 lg:grid-cols-2">
      <div className="space-y-3">
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={9} disabled={!canEdit} className="font-mono text-[13px]" />
        {canEdit && (
          <>
            <div className="flex flex-wrap gap-1.5">
              {TEMPLATE_VARIABLES.map((v) => (
                <button key={v} type="button" onClick={() => insert(v)} title={TEMPLATE_VARIABLE_LABELS[v]}
                  className="rounded-full border border-slate-200 bg-white px-2 py-0.5 font-mono text-xs text-slate-600 hover:border-brand-400 hover:text-brand-700">
                  {`{{${v}}}`}
                </button>
              ))}
            </div>
            <p className="text-xs text-slate-500">Toque una variable para agregarla. Use *asteriscos* para negrita. Si no hay link, la frase que lo introduce se quita sola.</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" icon={<Save className="h-4 w-4" />} loading={busy} disabled={!dirty || !text.trim()} onClick={() => void save(text)}>Guardar</Button>
              {customized && <Button size="sm" variant="secondary" icon={<RotateCcw className="h-4 w-4" />} loading={busy} onClick={() => void save("")}>Restaurar original</Button>}
              {dirty && <Button size="sm" variant="ghost" onClick={() => setText(current)}>Descartar cambios</Button>}
            </div>
          </>
        )}
      </div>
      <div>
        <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500"><Eye className="h-3.5 w-3.5" /> Vista previa (datos de ejemplo)</div>
        <WhatsAppPreview text={renderTemplate(text, SAMPLE(taller))} />
      </div>
    </div>
  );
}

function TemplatesTab() {
  const { role } = useAuth();
  const canEdit = role === "admin" || role === "manager";
  const { bodies, loading, error } = useTemplateOverrides();
  const { settings } = useSettings();
  const [open, setOpen] = useState<string | null>(DEFAULT_TEMPLATES[0]?.key ?? null);
  if (error) return <ErrorState message={error} />;
  if (loading) return <div className="space-y-3"><Skeleton className="h-14" /><Skeleton className="h-14" /></div>;
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3 rounded-xl border border-brand-100 bg-brand-50/60 px-4 py-3 text-sm text-slate-700">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
        <p>Estos son los mensajes que el sistema prepara para WhatsApp. Los cambios se usan de inmediato en todo el panel.{!canEdit && " Solo administración y gerencia pueden editarlos."}</p>
      </div>
      {DEFAULT_TEMPLATES.map((t) => {
        const customized = !!bodies[t.key]?.trim();
        return (
          <Card key={t.key}>
            <button type="button" onClick={() => setOpen(open === t.key ? null : t.key)} className="flex w-full items-center gap-3 px-5 py-4 text-left">
              <MessageCircle className="h-5 w-5 shrink-0 text-[#1faa53]" />
              <div className="min-w-0 flex-1">
                <div className="font-semibold text-slate-900">{t.name}</div>
                <div className="truncate text-xs text-slate-500">{(bodies[t.key]?.trim() || t.body).replace(/\n+/g, " ")}</div>
              </div>
              {customized && <Badge tone="blue">Editada</Badge>}
            </button>
            {(t.key === "carwashReady" || t.key === "carwashReadyPaid") && customized && !/\{\{\s*link\s*\}\}/.test(bodies[t.key] ?? "") && (
              <p className="mx-5 mb-3 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Esta plantilla no incluye {"{{link}}"}: el cliente no recibirá el link para pagar con tarjeta o subir su comprobante. Agréguelo o restaure el texto original.
              </p>
            )}
            {open === t.key && <div className="border-t border-slate-100"><TemplateEditor t={t} saved={bodies[t.key]} canEdit={canEdit} taller={settings.name || "RAPIFIX"} /></div>}
          </Card>
        );
      })}
    </div>
  );
}

function HistoryTab() {
  const { data, loading, error } = useMessageLog(300);
  const [search, setSearch] = useState("");
  const rows = useMemo(() => {
    const q = normalizeText(search.trim());
    if (!q) return data;
    const digits = q.replace(/\D/g, "");
    return data.filter((m) =>
      normalizeText(`${m.name} ${m.orderCode ?? ""} ${m.context} ${m.createdByName} ${m.body}`).includes(q) || (digits.length >= 4 && m.to.includes(digits)),
    );
  }, [data, search]);

  return (
    <Card>
      <CardHeader title="Mensajes enviados" description="Mensajes automáticos y los que se abrieron en WhatsApp a mano. Últimos 300." />
      <div className="border-b border-slate-100 p-3 sm:px-5">
        <div className="relative max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar cliente, orden, teléfono o texto..."
            className="h-10 w-full rounded-[10px] border border-slate-200 bg-white pl-9 pr-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-4 focus:ring-brand-100" />
        </div>
      </div>
      {error ? <ErrorState message={error} /> : loading ? (
        <div className="space-y-3 p-5"><Skeleton className="h-16" /><Skeleton className="h-16" /></div>
      ) : !rows.length ? (
        <EmptyState icon={<History className="h-7 w-7" />} title={search ? "Sin resultados" : "Todavía no hay mensajes"} description={search ? "Pruebe con otro nombre u orden." : "Aparecerán aquí cuando se envíe el primer WhatsApp desde el panel."} />
      ) : (
        <ul className="divide-y divide-slate-100">
          {rows.map((m) => (
            <li key={m.id} className="px-5 py-3.5">
              <details>
                <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-semibold text-slate-900">{m.name || formatPhone(m.to)}</span>
                  <span className="text-xs text-slate-500">{formatPhone(m.to)}</span>
                  <Badge tone="gray">{m.context}</Badge>
                  <Badge tone={m.mode === "auto" ? "blue" : "gray"}>{m.mode === "auto" ? "Automático" : "Manual"}</Badge>
                  {m.mode === "auto" && m.status && <Badge tone={STATUS_TONE[m.status]}>{WA_OUTBOX_STATUS_LABELS[m.status]}</Badge>}
                  {m.mode === "auto" && m.status === "sent" && (m as { delivery?: string }).delivery && ["delivered", "read"].includes((m as { delivery?: string }).delivery!) && <Badge tone="green">{(m as { delivery?: string }).delivery === "read" ? "Leído" : "Entregado"}</Badge>}
                  {m.orderId && m.orderCode && <Link to={`/ordenes/${m.orderId}`} className="text-xs font-semibold text-brand-700 hover:underline" onClick={(e) => e.stopPropagation()}>{m.orderCode}</Link>}
                  <span className="ml-auto text-xs text-slate-500">{formatDate(m.at, true)} · {m.createdByName}</span>
                  <span className="w-full truncate text-sm text-slate-600">{m.body.replace(/\n+/g, " ")}</span>
                </summary>
                <div className="mt-3 max-w-xl">
                  {m.mode === "auto" && m.error && m.status !== "sent" && <p className="mb-2 text-xs text-red-700">Motivo: {m.error}</p>}
                  <WhatsAppPreview text={m.body} />
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function QueueRow({ m }: { m: WaOutbox }) {
  const [busy, setBusy] = useState(false);
  const run = async (fn: (d: { id: string }) => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn({ id: m.id });
      toast.success(ok);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="px-5 py-3.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold text-slate-900">{m.name || formatPhone(m.to)}</span>
        <span className="text-xs text-slate-500">{formatPhone(m.to)}</span>
        <Badge tone={STATUS_TONE[m.status]}>{WA_OUTBOX_STATUS_LABELS[m.status]}</Badge>
        <Badge tone="gray">{m.context}</Badge>
        {m.orderId && m.orderCode && <Link to={`/ordenes/${m.orderId}`} className="text-xs font-semibold text-brand-700 hover:underline">{m.orderCode}</Link>}
        <span className="ml-auto text-xs text-slate-500">{formatDate(m.createdAt, true)} · {m.createdByName}</span>
      </div>
      <p className="mt-1 line-clamp-2 text-sm text-slate-600">{m.body.replace(/\n+/g, " ")}</p>
      {m.error && <p className="mt-1 text-xs text-red-700">Motivo: {m.error}</p>}
      {m.status === "queued" && <p className="mt-1 text-xs text-slate-500">Si no sale, se cancela solo el {formatDate(m.expiresAt, true)}.</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {(m.status === "failed" || m.status === "cancelled") && <Button size="sm" variant="secondary" icon={<RotateCcw className="h-4 w-4" />} loading={busy} onClick={() => void run(retryWhatsApp, "Mensaje puesto en cola otra vez")}>Reintentar</Button>}
        {m.status === "queued" && <Button size="sm" variant="ghost" icon={<X className="h-4 w-4" />} loading={busy} onClick={() => void run(cancelWhatsApp, "Mensaje cancelado")}>Cancelar</Button>}
      </div>
    </li>
  );
}

function QueueTab() {
  const { data, loading, error } = useOutbox(100);
  const rows = useMemo(() => data.filter((m) => m.status !== "sent"), [data]);
  return (
    <Card>
      <CardHeader title="En cola y fallidos" description="Mensajes automáticos que todavía no salen o que no se pudieron enviar. Entre los últimos 100." />
      {error ? <ErrorState message={error} /> : loading ? (
        <div className="space-y-3 p-5"><Skeleton className="h-16" /><Skeleton className="h-16" /></div>
      ) : !rows.length ? (
        <EmptyState icon={<History className="h-7 w-7" />} title="Nada pendiente" description="Todos los mensajes automáticos recientes se enviaron." />
      ) : (
        <ul className="divide-y divide-slate-100">{rows.map((m) => <QueueRow key={m.id} m={m} />)}</ul>
      )}
    </Card>
  );
}

export function WhatsAppPage() {
  const [tab, setTab] = useState<Tab>("history");
  const { settings, availability } = useWaAuto();
  return (
    <>
      <PageHeader title="WhatsApp" description="Historial de mensajes y plantillas." />
      <div className="mb-5 flex items-start gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
        <MessageCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#1faa53]" />
        {!settings.waAuto ? (
          <p>Los mensajes se envían a mano: el sistema abre WhatsApp con el texto listo y la persona toca enviar. El envío automático se elige en Configuración → WhatsApp.</p>
        ) : availability === "ready" && settings.provider === "wasender" ? (
          <p>WhatsApp por <b className="text-emerald-700">WaSender (en la nube)</b>: los mensajes salen con un clic, con una pausa de 6 a 10 segundos entre uno y otro.</p>
        ) : availability === "ready" ? (
          <p>WhatsApp automático <b className="text-emerald-700">conectado</b>: los mensajes salen solos desde la computadora del taller, de 7:00 a.m. a 8:00 p.m.</p>
        ) : (
          <p>WhatsApp automático <b className="text-amber-700">no disponible</b> ({WA_AVAILABILITY_LABELS[availability].toLowerCase()}). Mientras tanto los mensajes se envían a mano, como siempre.</p>
        )}
      </div>
      <div className="mb-4"><Tabs tabs={[{ value: "history", label: "Mensajes enviados" }, { value: "queue", label: "En cola / fallidos" }, { value: "templates", label: "Plantillas" }]} value={tab} onChange={setTab} /></div>
      {tab === "history" ? <HistoryTab /> : tab === "queue" ? <QueueTab /> : <TemplatesTab />}
    </>
  );
}
