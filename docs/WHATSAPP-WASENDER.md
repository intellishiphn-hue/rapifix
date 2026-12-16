# WhatsApp en la nube con WaSender

Con WaSender los avisos a los clientes salen **desde la nube, con un clic**, sin una computadora
encendida en el taller. Usa la misma cola, el mismo historial y las mismas plantillas que ya tenía
RAPIFIX (el envío manual por wa.me y OpenWA siguen disponibles).

## Antes de empezar: lea esto

- **WaSender no es la API oficial de WhatsApp.** Funciona vinculando el número como un "WhatsApp Web"
  (igual que OpenWA). Con el uso de RAPIFIX (pocos mensajes, solo a clientes propios que esperan el
  aviso, con pausas entre mensajes) el riesgo de que WhatsApp restrinja el número es **bajo, pero no es
  cero**. Si eso pasara, se apela desde la app de WhatsApp; el envío manual siempre queda disponible.
- **La clave (API key) de WaSender nunca se pega en un chat, correo, WhatsApp ni captura de pantalla**
  (tampoco a Claude ni a un programador). Solo se escribe una vez, en su propia Terminal, en el paso 3.
  Queda guardada en Google Secret Manager y solo la usa el servidor. El panel nunca la ve.
- El **código QR** de WhatsApp tampoco se comparte con nadie.

## Cómo funciona, en simple

1. En RAPIFIX alguien toca **Enviar** (o el aviso sale solo, si lo activó). El mensaje queda en la cola.
2. El servidor lo manda a WaSender en esa misma acción (unos segundos). Si hay otro mensaje saliendo,
   espera su turno: **entre un mensaje y otro hay una pausa de 6 a 10 segundos** (al azar), y nunca se
   mandan dos a la vez.
3. El estado se ve en el aviso de la pantalla y en la bitácora: **En cola → Enviado**, o **Falló** con el
   motivo. Si configura el webhook (opcional) también se ve **Entregado / Leído**.

Reglas que el sistema aplica solo:

- **No hay límite de horario**: los mensajes salen en cuanto se encolan, a cualquier hora (a veces el
  taller trabaja hasta tarde). Opcional: en Configuración → WhatsApp puede activar **"Solo enviar
  automáticos en una franja"** (por ejemplo de 7:00 a.m. a 8:00 p.m.). Eso solo afecta a los avisos que
  salen solos; lo que una persona envía con un clic sale siempre de inmediato.
- Si WaSender falla por algo temporal (sin internet, error 5xx o "demasiados mensajes" 429), se
  **reintenta hasta 3 veces** (1 minuto y 5 minutos después; con 429 espera lo que pida WaSender).
- Si WaSender dice que el número o el texto no sirven (error 4xx), **no se reintenta**: queda en
  "Falló" con el motivo para corregir el teléfono del cliente.
- Si WaSender rechaza la clave (401/403), se deja de intentar por 10 minutos y el panel avisa.
- El mismo texto al mismo número no sale dos veces en un minuto, y hay un máximo diario (200 por
  defecto, se cambia en Configuración).
- **Nunca hay envíos masivos**: no existe un botón de "enviar a todos". Cada mensaje es para un cliente
  por algo suyo (su orden, su cotización, su carro listo, su cita, su seguimiento).

## Qué sale con un clic y qué sale solo

| Aviso | Dónde | Normal (apagado) | Encendido en Configuración |
| --- | --- | --- | --- |
| Cotización lista | Orden → Cotización → Enviar al cliente | Se muestra el mensaje y se toca **Enviar** | Sale solo |
| Vehículo listo | Cambiar la orden a Listo | Se muestra el mensaje y se toca **Enviar** | Sale solo |
| Otros cambios de estado | Recibido, en reparación, entregado... | Se muestra el mensaje y se toca **Enviar** | Sale solo |
| Carwash listo | Cola del carwash → Listo | Se muestra el mensaje y se toca **Enviar** | Sale solo |
| Recordatorio de cita un día antes | Lo genera el servidor a las 8:00 a.m. | El dashboard muestra "Citas de mañana" con **Recordar** | Sale solo, una vez al día |
| Seguimiento post-servicio | Lo genera el servidor a las 8:00 a.m. | El dashboard muestra los seguimientos con **Enviar WhatsApp** | Sale solo (solo los del día; nunca atrasados) |
| Links de pago, historial, mantenimiento, cobros, membresías | Cada pantalla | Se muestra el mensaje y se toca **Enviar** | (siempre con un clic) |

Con un clic: el mensaje aparece como vista previa (burbuja verde). Si quiere cambiar algo toque
**Editar**; si no, solo **Enviar**. El aviso de abajo a la derecha dice "Enviando..." y luego
"Mensaje enviado a Juan" o el motivo si falló.

Todos los avisos automáticos vienen **apagados**, salvo los de cambio de estado de la orden si ya tenía
encendido "Enviar sin preguntar" con OpenWA.

---

## Paso 1. Crear la cuenta y la sesión en WaSender

1. Entre a https://www.wasenderapi.com y cree una cuenta (con el correo del taller).
2. Elija un plan. Revise en la página de WaSender cuántos mensajes y sesiones incluye: RAPIFIX usa
   **una sola sesión** (un número).
3. En el panel de WaSender cree una **sesión** (WhatsApp Session) nueva:
   - Nombre: `RAPIFIX`
   - Número: el de WhatsApp de RAPIFIX.
   - Deje apagadas las opciones de "mensajes masivos" o "campañas" si aparecen.
4. Toque **Conectar** (Connect). Aparece un **código QR**.
5. En el teléfono de RAPIFIX: WhatsApp → menú (⋮ en Android, Configuración en iPhone) → **Dispositivos
   vinculados** → **Vincular un dispositivo** → escanee el QR.
6. Espere a que la sesión diga **Connected**.
7. En la sesión busque la **API key** (dice algo como "API Key" o "Session API Key"). **No la copie en
   ningún chat ni documento.** La va a pegar directamente en el paso 3.

> Si ya usa OpenWA con el mismo número: está bien vincular los dos a la vez (WhatsApp permite varios
> dispositivos vinculados), pero **elija solo uno** como proveedor en RAPIFIX. Cuando WaSender ya
> funcione, apague el programa de la computadora del taller.

## Paso 2. Permiso para guardar secretos (una sola vez)

La publicación automática desde GitHub usa la cuenta de servicio `github-deploy`
(docs/DEPLOY-AUTOMATICO.md). Para que pueda publicar funciones que usan secretos, agréguele un rol:

1. https://console.cloud.google.com → proyecto **rapifix-prod-a1b2c** → IAM y administración → IAM.
2. Busque `github-deploy@rapifix-prod-a1b2c.iam.gserviceaccount.com` → lápiz (editar) →
   **+ Agregar otro rol** → **Administrador de Secret Manager** (`Secret Manager Admin`) → Guardar.

(Si publica a mano desde su computadora con su propia cuenta de dueño, no hace falta.)

## Paso 3. Guardar la clave en el servidor (en su Terminal)

En su computadora, en la carpeta del proyecto RAPIFIX:

```
npx firebase functions:secrets:set WASENDER_API_KEY --project rapifix-prod-a1b2c
```

Le pide el valor (no se ve mientras escribe). Pegue la API key del paso 1 y presione Enter.

**Importante:** este secreto tiene que existir **antes** de publicar las funciones, aunque todavía use
el envío manual u OpenWA: si falta, la publicación de las funciones falla. Si todavía no tiene cuenta de
WaSender, puede guardar por ahora cualquier texto (por ejemplo `pendiente`) y cambiarlo después con el
mismo comando.

Si va a usar el webhook (paso 6), guarde también su secreto. Invente una frase larga (más de 32
letras y números, sin espacios) y guárdela:

```
npx firebase functions:secrets:set WASENDER_WEBHOOK_SECRET --project rapifix-prod-a1b2c
```

También tiene que existir antes de publicar (si no usará el webhook, guarde igual una frase al azar).

Para cambiar una clave más adelante: repita el comando con la nueva y vuelva a publicar las funciones
(`npm run deploy:functions`), porque cada función lee el secreto al arrancar.

## Paso 4. Publicar

Con la publicación automática: haga `git push` a `main` (corre pruebas y publica todo).
A mano:

```
npm run deploy:functions
npm run deploy:hosting
```

No hay cambios en reglas de Firestore ni de Storage, ni índices nuevos.

## Paso 5. Activar WaSender en RAPIFIX

1. Entre con un usuario **administrador** → **Configuración → WhatsApp**.
2. Elija **WaSender (en la nube)**.
3. Toque **Probar conexión**. Debe decir **Conectado**.
4. Escriba su propio celular en "Número para la prueba" y toque **Probar**. Debe llegarle un mensaje de
   prueba desde el número de RAPIFIX.
5. Pruebe con una orden suya: cambie el estado y toque **Enviar**. Abajo debe verse *En cola → Enviado*.
6. Cuando esté conforme, encienda los avisos que quiera que salgan solos (recomendación: empiece con
   "Vehículo listo" y "Carwash listo", y revise unos días antes de encender los demás).

Para volver atrás: elija **Manual (wa.me)** u **OpenWA**. Los mensajes que estaban en cola de WaSender
siguen saliendo por WaSender; "Reintentar" usa el proveedor que esté elegido en ese momento.

## Paso 6 (opcional). Webhook de estados: Entregado / Leído

Sin webhook todo funciona igual; solo no se ve si el cliente ya recibió o leyó el mensaje.

1. Dé acceso público a la función (la llama WaSender sin sesión de Firebase; se protege con el secreto):
   ```
   gcloud run services add-iam-policy-binding wasenderwebhook --region=us-central1 --member=allUsers --role=roles/run.invoker --project=rapifix-prod-a1b2c
   ```
   (o en la consola: Cloud Run → `wasenderwebhook` → Seguridad → "Permitir acceso público").
2. En WaSender, en la configuración de la sesión → **Webhook**:
   - URL: `https://us-central1-rapifix-prod-a1b2c.cloudfunctions.net/wasenderWebhook`
   - Secreto (Webhook secret): la misma frase que guardó como `WASENDER_WEBHOOK_SECRET`.
   - Eventos: marque los de estado del mensaje (por ejemplo `message-receipt.update` o `messages.update`).
     No hace falta marcar los mensajes entrantes.
3. Guarde. WaSender manda el secreto en el encabezado `X-Webhook-Signature`; si no coincide, RAPIFIX
   responde 401 y no guarda nada.

El formato exacto de los eventos de estado no está documentado por WaSender, así que RAPIFIX lo lee con
cuidado: guarda el evento tal cual por 14 días (`tenants/{tid}/waEvents`) y solo marca Entregado/Leído
cuando encuentra el número de mensaje (`msgId`) que devolvió el envío. Si no lo encuentra, no hace nada.
(Opcional: en Firestore → TTL, cree una política sobre el campo `expireAt` de `waEvents` para que se
borren solos.)

## Cómo cuidar el número

- **Solo mensajes transaccionales a clientes propios**: su orden, su cotización, su carro listo, su
  cita, su link de pago. Nada de promociones ni listas de difusión con este sistema.
- **No escriba a quien no ha sido cliente** ni a números comprados o sacados de internet.
- **Espaciado**: el sistema ya deja 6 a 10 segundos entre mensajes. No lo intente acelerar.
- **Horario**: no hay límite, pero para los avisos que salen solos conviene evitar la madrugada. Si
  quiere, active "Solo enviar automáticos en una franja" (por ejemplo 7:00 a.m. a 8:00 p.m.).
- **Texto variado y con el nombre del cliente**: las plantillas ya llevan nombre, vehículo y orden. Evite
  editar las plantillas para que todos los mensajes queden idénticos.
- Pocos mensajes: el límite diario es un tope de seguridad, no una meta.
- Si un cliente pide que no le escriban, respételo.
- Siga usando el WhatsApp del teléfono normal (contestar a mano es buena señal).
- Si WhatsApp muestra un aviso de cuenta restringida: vuelva a **Manual (wa.me)** unos días y no insista.

## Qué hacer si algo falla

| Lo que dice el panel | Qué pasó | Qué hacer |
| --- | --- | --- |
| **WaSender desconectado: escanee el QR** | El teléfono cerró el dispositivo vinculado o WaSender perdió la sesión | En wasenderapi.com abra la sesión, toque Conectar y escanee el QR de nuevo. Luego **Probar conexión** |
| **WaSender rechazó la clave** | La API key cambió o está mal | Guarde la nueva (paso 3), publique las funciones y toque **Probar conexión** |
| **Falta guardar la clave de WaSender en el servidor** | No existe el secreto | Paso 3 y publicar |
| Mensaje en **Falló: WaSender no aceptó el mensaje** | Número del cliente mal escrito o sin WhatsApp | Corrija el teléfono y toque **Reintentar** (WhatsApp → En cola / fallidos) |
| Mensaje en **En cola** mucho tiempo | WaSender no responde o pidió esperar (429) | Se reintenta solo. Si pasa seguido, revise el plan de WaSender |

Mientras se arregla, el panel vuelve al envío manual: no se pierde nada.

## Para quien da mantenimiento (técnico)

- Proveedor y avisos: `tenants/{tid}/settings/whatsapp` → `provider` (`manual` | `openwa` | `wasender`),
  `waAuto` (se guarda junto, por compatibilidad), `autoEvents.{quoteReady, vehicleReady, orderStatus,
  carwashReady, appointmentReminder, followUp}`, `autoHoursOnly`, `autoFromHour`, `autoToHour`,
  `dailyLimit`. Sin `provider` guardado: `openwa` si `waAuto` era true, si no `manual`.
- Cola: la misma `tenants/{tid}/waOutbox` con `provider: "wasender"`, `auto` (aviso automático),
  `waMessageId` (msgId de WaSender) y `delivery` (webhook). El worker de OpenWA ignora los de WaSender.
- Estado de la sesión (lo lee el panel): `tenants/{tid}/waStatus/wasender`. Permiso de envío y
  espaciado (solo servidor): `tenants/{tid}/private/wasender` (`leaseUntil`, `nextAllowedAt`, `autoDay`).
- Funciones nuevas: `wasenderTick` (cada minuto: avisos del día y cola), `wasenderAdmin` (callable,
  solo admin: `status` y `test`), `wasenderWebhook` (HTTP, opcional, acceso público).
  Modificadas: `queueWhatsApp` (proveedor, envío inmediato con WaSender, marca `auto`), `retryWhatsApp`
  (usa el proveedor actual), `waWorker` (solo toma mensajes de OpenWA).
- Secretos: `WASENDER_API_KEY` (queueWhatsApp, retryWhatsApp, wasenderTick, wasenderAdmin) y
  `WASENDER_WEBHOOK_SECRET` (wasenderWebhook).
- API usada: `POST https://www.wasenderapi.com/api/send-message` con `Authorization: Bearer <key>` y
  `{ "to": "+504XXXXXXXX", "text": "..." }`; `GET /api/status`.
- Lógica pura y pruebas: `packages/shared/src/waSender.ts` (`__tests__/waSender.test.ts`): número E.164,
  franja opcional, reintentos por código HTTP, espaciado, cliente con fetch simulado (200, 401, 429, 500,
  red) y lectura del webhook.
