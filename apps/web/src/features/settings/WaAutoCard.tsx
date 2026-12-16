import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Cloud, Copy, ExternalLink, KeyRound, MessageCircle, PlugZap, Send } from "lucide-react";
import {
  formatPhoneIntl, hnDayKey, WA_AUTO_EVENT_LABELS, WA_AUTO_EVENTS, WA_AVAILABILITY_LABELS, WA_PROVIDER_LABELS, WA_PROVIDERS,
  WASENDER_STATE_LABELS, type WaAutoEvent, type WaAvailability, type WaProvider,
} from "@rapifix/shared";
import { cn } from "@/lib/cn";
import { Select } from "@/components/ui/Field";
import { WaLog } from "@/features/whatsapp/WaLog";
import { useAuth } from "@/lib/auth/useAuth";
import { errorMessage } from "@/lib/errors";
import { formatDate, formatRelative, toDate } from "@/lib/format";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Field";
import {
  createWaWorkerToken, revokeWaWorkerToken, saveWaAutoSettings, useOutbox, useWaAuto, WA_DOC_URL, WASENDER_DOC_URL, wasenderAdmin,
} from "@/features/whatsapp/auto";

const TONE: Record<WaAvailability, "green" | "gray" | "amber" | "red"> = {
  ready: "green", off: "gray", offline: "red", unlinked: "amber", starting: "amber", gateway_down: "red", cloud_unlinked: "amber", cloud_key: "red",
};

const PROVIDER_HINT: Record<WaProvider, string> = {
  manual: "Se abre WhatsApp con el texto listo y la persona toca enviar.",
  openwa: "Sale solo desde la computadora del taller (tiene que estar encendida).",
  wasender: "Sale solo desde la nube, con un clic. No necesita computadora encendida.",
};
const HOURS = Array.from({ length: 25 }, (_, h) => h);
const hourText = (h: number) => (h === 0 || h === 24 ? "12:00 a.m." : h === 12 ? "12:00 p.m." : h < 12 ? `${h}:00 a.m.` : `${h - 12}:00 p.m.`);

/**
 * Ajustes > WhatsApp: proveedor de envío (manual, OpenWA o WaSender), avisos automáticos por tipo,
 * prueba de conexión de WaSender, clave de OpenWA y bitácora de mensajes recientes.
 */
export function WaAutoCard({ isAdmin }: { isAdmin: boolean }) {
  const { user } = useAuth();
  const { settings, status, cloud, availability, loading } = useWaAuto();
  const [checking, setChecking] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [testing, setTesting] = useState(false);
  const outbox = useOutbox(100);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<"create" | "revoke" | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ token: string; url: string } | null>(null);
  const [limit, setLimit] = useState<string | null>(null);

  // Estado de la computadora aunque el interruptor esté apagado
  const machine = availability === "off" ? (status?.lastSeenAt ? "Apagado (la computadora está configurada)" : "Apagado") : WA_AVAILABILITY_LABELS[availability];
  const today = useMemo(() => {
    const day = hnDayKey(Date.now());
    const rows = outbox.data.filter((m) => { const d = toDate(m.createdAt); return d ? hnDayKey(d) === day : true; });
    return {
      queued: outbox.data.filter((m) => m.status === "queued" || m.status === "sending").length,
      sent: rows.filter((m) => m.status === "sent").length,
      failed: rows.filter((m) => m.status === "failed").length,
    };
  }, [outbox.data]);

  const save = async (patch: Parameters<typeof saveWaAutoSettings>[0], ok: string) => {
    if (!user) return;
    setSaving(true);
    try {
      await saveWaAutoSettings(patch, user.uid);
      toast.success(ok);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const saveLimit = () => {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 1000) {
      toast.error("El límite debe ser un número entre 1 y 1000");
      return;
    }
    void save({ dailyLimit: n }, "Límite guardado").then(() => setLimit(null));
  };

  const runToken = async () => {
    setBusy(true);
    try {
      if (confirm === "create") setCreated(await createWaWorkerToken({}));
      else {
        await revokeWaWorkerToken({});
        toast.success("Clave anulada. La computadora del taller ya no puede enviar.");
      }
      setConfirm(null);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const checkConnection = async () => {
    setChecking(true);
    try {
      const r = await wasenderAdmin({ action: "status" });
      if (r.state === "connected") toast.success("WaSender conectado");
      else toast.error(r.state ? WASENDER_STATE_LABELS[r.state] : "No se pudo consultar WaSender");
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setChecking(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const r = await wasenderAdmin({ action: "test", to: testTo });
      if (r.status === "sent") toast.success("Mensaje de prueba enviado. Revise el WhatsApp de ese número.");
      else if (r.status === "failed") toast.error(`No se pudo enviar la prueba${r.error ? `: ${r.error}` : ""}`);
      else toast.message("La prueba quedó en cola y sale en unos segundos.");
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success("Copiado"), () => toast.error("No se pudo copiar"));

  return (
    <Card>
      <CardHeader title="WhatsApp" description="Cómo salen los avisos a los clientes." />
      <div className="space-y-4 p-5 text-sm">
        {loading ? <p className="text-slate-500">Cargando…</p> : (
          <>
            <div role="radiogroup" aria-label="Proveedor de envío" className="space-y-2">
              {WA_PROVIDERS.map((p) => (
                <button key={p} type="button" role="radio" aria-checked={settings.provider === p} disabled={saving}
                  onClick={() => settings.provider !== p && void save({ provider: p, waAuto: p !== "manual" }, `Envío: ${WA_PROVIDER_LABELS[p]}`)}
                  className={cn("flex w-full items-start gap-2.5 rounded-xl border p-3 text-left transition disabled:opacity-60",
                    settings.provider === p ? "border-brand-400 bg-brand-50 ring-1 ring-brand-300" : "border-slate-200 hover:bg-slate-50")}>
                  <span className={cn("mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2", settings.provider === p ? "border-brand-600" : "border-slate-300")}>
                    {settings.provider === p && <span className="h-2 w-2 rounded-full bg-brand-600" />}
                  </span>
                  <span><span className="block font-semibold text-slate-900">{WA_PROVIDER_LABELS[p]}</span><span className="block text-xs text-slate-500">{PROVIDER_HINT[p]}</span></span>
                </button>
              ))}
            </div>

            {settings.provider === "wasender" && (
              <div className="space-y-3 rounded-xl border border-slate-200 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Cloud className="h-4 w-4 text-brand-600" />
                  <Badge tone={cloud?.state === "connected" ? "green" : cloud?.state === "bad_key" || cloud?.state === "error" ? "red" : cloud?.state ? "amber" : "gray"} className="whitespace-normal text-left">
                    {cloud?.state ? WASENDER_STATE_LABELS[cloud.state] : "Sin probar todavía"}
                  </Badge>
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                  <div><dt className="text-slate-500">Última prueba</dt><dd className="font-semibold text-slate-800">{cloud?.checkedAt ? formatRelative(cloud.checkedAt) : "Nunca"}</dd></div>
                  <div><dt className="text-slate-500">Último envío</dt><dd className="font-semibold text-slate-800">{cloud?.lastSentAt ? formatRelative(cloud.lastSentAt) : "Ninguno"}</dd></div>
                </dl>
                {cloud?.lastError && cloud.state !== "connected" && <p className="text-xs text-red-700">Último error: {cloud.lastError}</p>}
                {isAdmin ? (
                  <>
                    <Button variant="secondary" className="w-full" icon={<PlugZap className="h-4 w-4" />} loading={checking} onClick={() => void checkConnection()}>Probar conexión</Button>
                    <div className="flex gap-2">
                      <Input value={testTo} onChange={(e) => setTestTo(e.target.value)} inputMode="tel" placeholder="Número para la prueba" aria-label="Número para el mensaje de prueba" className="h-10" />
                      <Button variant="secondary" icon={<Send className="h-4 w-4" />} loading={testing} disabled={testTo.replace(/\D/g, "").length < 8} onClick={() => void sendTest()}>Probar</Button>
                    </div>
                  </>
                ) : <p className="text-xs text-slate-500">Solo el administrador puede probar la conexión.</p>}
                <p className="text-xs text-slate-500">La clave de WaSender vive solo en el servidor (Secret Manager). Nunca se escribe en el panel.</p>
                <a href={WASENDER_DOC_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">
                  Cómo conectar WaSender paso a paso <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}

            {settings.provider === "openwa" && (
              <div className="space-y-3 rounded-xl border border-slate-200 p-3">
                <div className="flex items-start gap-2">
                  <MessageCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#1faa53]" />
                  <Badge tone={TONE[availability]} className="whitespace-normal text-left">{machine}</Badge>
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                  <div><dt className="text-slate-500">Número vinculado</dt><dd className="tabular font-semibold text-slate-800">{status?.phone ? formatPhoneIntl(status.phone) : "Sin vincular"}</dd></div>
                  <div><dt className="text-slate-500">Última conexión</dt><dd className="font-semibold text-slate-800" title={formatDate(status?.lastSeenAt, true)}>{status?.lastSeenAt ? formatRelative(status.lastSeenAt) : "Nunca"}</dd></div>
                </dl>
              </div>
            )}

            {settings.provider !== "manual" && (
              <>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                  <div><dt className="text-slate-500">En cola</dt><dd className="tabular font-semibold text-slate-800">{today.queued}</dd></div>
                  <div><dt className="text-slate-500">Hoy: enviados / fallidos</dt><dd className="tabular font-semibold text-slate-800">{today.sent} / <span className={today.failed ? "text-red-600" : undefined}>{today.failed}</span></dd></div>
                </dl>
                <div className="space-y-2 border-t border-slate-100 pt-4">
                  <div className="font-semibold text-slate-800">Avisos que salen solos</div>
                  <p className="text-xs text-slate-500">Apagado: al hacer la acción se muestra el mensaje con el botón Enviar (un clic). Encendido: sale sin preguntar. Siempre a un solo cliente, por algo suyo.</p>
                  {WA_AUTO_EVENTS.map((e: WaAutoEvent) => (
                    <label key={e} className="flex items-start gap-2">
                      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-600" checked={settings.autoEvents[e]} disabled={saving}
                        onChange={(ev) => void save({ autoEvents: { ...settings.autoEvents, [e]: ev.target.checked } }, ev.target.checked ? `"${WA_AUTO_EVENT_LABELS[e].label}" sale solo` : `"${WA_AUTO_EVENT_LABELS[e].label}" con un clic`)} />
                      <span><span className="font-medium text-slate-800">{WA_AUTO_EVENT_LABELS[e].label}</span><span className="block text-xs text-slate-500">{WA_AUTO_EVENT_LABELS[e].hint}</span></span>
                    </label>
                  ))}
                </div>
                {settings.provider === "wasender" && (
                  <div className="space-y-2 border-t border-slate-100 pt-4">
                    <label className="flex items-start gap-2">
                      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-600" checked={settings.autoHoursOnly} disabled={saving}
                        onChange={(e) => void save({ autoHoursOnly: e.target.checked }, "Guardado")} />
                      <span><span className="font-medium text-slate-800">Solo enviar automáticos en una franja</span><span className="block text-xs text-slate-500">Apagado: todo sale en cuanto se encola, a cualquier hora. No aplica a los envíos de un clic.</span></span>
                    </label>
                    {settings.autoHoursOnly && (
                      <div className="flex flex-wrap items-center gap-2 pl-6 text-xs text-slate-600">
                        <span>Entre</span>
                        <Select aria-label="Desde" className="h-9 w-32" value={settings.autoFromHour} disabled={saving}
                          onChange={(e) => Number(e.target.value) < settings.autoToHour ? void save({ autoFromHour: Number(e.target.value) }, "Guardado") : toast.error("La hora de inicio debe ser antes del final")}>
                          {HOURS.slice(0, 24).map((h) => <option key={h} value={h}>{hourText(h)}</option>)}
                        </Select>
                        <span>y</span>
                        <Select aria-label="Hasta" className="h-9 w-32" value={settings.autoToHour} disabled={saving}
                          onChange={(e) => Number(e.target.value) > settings.autoFromHour ? void save({ autoToHour: Number(e.target.value) }, "Guardado") : toast.error("La hora final debe ser después del inicio")}>
                          {HOURS.slice(1).map((h) => <option key={h} value={h}>{hourText(h)}</option>)}
                        </Select>
                      </div>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                  <span>Máximo de mensajes por día:</span>
                  {limit === null ? (
                    <><b className="tabular text-slate-800">{settings.dailyLimit}</b><button type="button" className="font-semibold text-brand-700 hover:underline" onClick={() => setLimit(String(settings.dailyLimit))}>Cambiar</button></>
                  ) : (
                    <><Input type="number" min={1} max={1000} value={limit} onChange={(e) => setLimit(e.target.value)} className="h-9 w-24" /><Button size="sm" loading={saving} onClick={saveLimit}>Guardar</Button><Button size="sm" variant="ghost" onClick={() => setLimit(null)}>Cancelar</Button></>
                  )}
                </div>
                <p className="text-xs text-slate-500">{settings.provider === "wasender"
                  ? "Entre un mensaje y otro hay una pausa de 6 a 10 segundos. Si WaSender falla, se reintenta hasta 3 veces. Si no está disponible, el panel vuelve al envío manual."
                  : "Solo se envía de 7:00 a.m. a 8:00 p.m. Si la computadora está apagada o WhatsApp se desconecta, el panel vuelve solo al envío manual."}</p>
              </>
            )}

            {settings.provider !== "manual" && (
              <div className="space-y-2 border-t border-slate-100 pt-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800">Mensajes recientes</span>
                  <Link to="/whatsapp" className="text-xs font-semibold text-brand-700 hover:underline">Ver todos</Link>
                </div>
                <WaLog rows={outbox.data.slice(0, 8).map((m) => ({
                  ...m, at: m.createdAt, scheduledFor: m.status === "queued" && (m.nextAttemptAt?.toMillis?.() ?? 0) > Date.now() + 60_000 ? m.nextAttemptAt : null,
                }))} empty="Todavía no hay mensajes automáticos." />
              </div>
            )}

            {settings.provider === "openwa" && <div className="space-y-2 border-t border-slate-100 pt-4">
              <p className="text-xs text-slate-500">
                Clave de conexión: {status?.hasToken ? <b className="text-slate-700">creada {formatRelative(status.tokenCreatedAt)}</b> : "sin crear"}.
                {" "}Se pone en la computadora del taller para que pueda enviar.
              </p>
              {isAdmin ? (
                <>
                  <Button variant="secondary" className="w-full" icon={<KeyRound className="h-4 w-4" />} onClick={() => setConfirm("create")}>{status?.hasToken ? "Generar una clave nueva" : "Generar clave de conexión"}</Button>
                  {status?.hasToken && <Button variant="ghost" className="w-full text-red-600 hover:text-red-700" onClick={() => setConfirm("revoke")}>Anular la clave</Button>}
                </>
              ) : <p className="text-xs text-slate-500">Solo el administrador puede generar la clave.</p>}
              <a href={WA_DOC_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">
                Guía de instalación paso a paso <ExternalLink className="h-3 w-3" />
              </a>
            </div>}
          </>
        )}
      </div>

      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onConfirm={() => void runToken()}
        loading={busy}
        title={confirm === "revoke" ? "Anular la clave de conexión" : "Generar clave de conexión"}
        message={confirm === "revoke"
          ? "La computadora del taller dejará de enviar mensajes hasta que le ponga una clave nueva."
          : status?.hasToken ? "La clave anterior deja de funcionar. Tendrá que poner la nueva en la computadora del taller." : "La clave se muestra una sola vez. Téngala a mano para copiarla en la computadora del taller."}
        confirmLabel={confirm === "revoke" ? "Anular" : "Generar"}
      />

      <Dialog open={!!created} onClose={() => setCreated(null)} title="Clave de conexión" description="Cópiela ahora: no se vuelve a mostrar." footer={<Button onClick={() => setCreated(null)}>Ya la copié</Button>}>
        {created && (
          <div className="space-y-4 text-sm">
            <div className="flex gap-2">
              <Input readOnly value={created.token} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
              <Button variant="secondary" icon={<Copy className="h-4 w-4" />} onClick={() => copy(created.token)} aria-label="Copiar clave" />
            </div>
            <ol className="list-decimal space-y-1.5 pl-5 text-slate-700">
              <li>En la computadora del taller abra la carpeta <b>wa-worker</b> y el archivo <b>.env</b>.</li>
              <li>Pegue la clave después de <span className="font-mono text-xs">RAPIFIX_WORKER_TOKEN=</span></li>
              <li>Revise que la dirección sea <span className="break-all font-mono text-xs">{created.url}</span></li>
              <li>Guarde el archivo y arranque el programa (<span className="font-mono text-xs">npm start</span>).</li>
            </ol>
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">Esta clave es como una contraseña. No la pegue en chats, correos ni capturas de pantalla. Si se filtra, genere una nueva.</p>
          </div>
        )}
      </Dialog>
    </Card>
  );
}
