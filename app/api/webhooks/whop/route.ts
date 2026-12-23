import { NextResponse } from "next/server";
import { z } from "zod";

import { prisma } from "@/src/lib/db";
import { syncMembership, syncPayment } from "@/src/lib/payments/whop";
import { verifySignature } from "@/src/lib/payments/whop-rules";

const eventSchema = z.object({
  type: z.string(),
  account_id: z.string().nullish(),
  data: z.object({ id: z.string(), payment: z.object({ id: z.string() }).nullish() }),
});

/** Cuánto se espera a que Whop asiente la comisión antes de aceptar el pago sin ella. */
const COMMISSION_WAIT_MS = 10 * 60_000;

/**
 * Whop avisa aquí de pagos, renovaciones, reembolsos y cancelaciones. El aviso solo dice
 * qué cambió: el estado se vuelve a leer en su API, así que repetirlo o recibirlo en
 * desorden no hace daño. Un error responde 5xx y Whop reintenta durante unos 3 días.
 */
export async function POST(request: Request) {
  const secret = process.env.WHOP_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "Webhook no configurado" }, { status: 501 });
  const body = await request.text();
  if (!verifySignature(request.headers, body, secret)) {
    return NextResponse.json({ error: "Firma no válida" }, { status: 401 });
  }

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "Evento no válido" }, { status: 400 });
  }
  const parsed = eventSchema.safeParse(json);
  // Los avisos de prueba del panel de Whop no traen cuenta y sus ids no existen.
  if (!parsed.success || !parsed.data.account_id) return NextResponse.json({ ignored: true });

  const { type, account_id, data } = parsed.data;
  const key = { provider: "WHOP" as const, providerEventId: request.headers.get("webhook-id")! };
  const event = await prisma.webhookEvent.upsert({
    where: { provider_providerEventId: key },
    // Solo ids: el aviso completo trae IP, dirección y datos de la tarjeta.
    create: { ...key, eventType: type, payload: { account_id, id: data.id, payment_id: data.payment?.id ?? null } },
    update: {},
  });
  if (event.processedAt) return NextResponse.json({ ok: true });

  const paymentId = type.startsWith("payment.") ? data.id : data.payment?.id;
  if (paymentId) {
    const settled = await syncPayment(paymentId);
    if (!settled && Date.now() - event.createdAt.getTime() < COMMISSION_WAIT_MS) {
      return NextResponse.json({ error: "Comisión sin asentar" }, { status: 503 });
    }
  } else if (type.startsWith("membership.")) {
    await syncMembership(data.id);
  }
  await prisma.webhookEvent.update({ where: { id: event.id }, data: { processedAt: new Date() } });
  return NextResponse.json({ ok: true });
}
