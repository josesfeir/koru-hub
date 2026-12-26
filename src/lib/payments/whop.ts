/**
 * Cobros con Whop. Cada comunidad tiene su propia cuenta de Whop, hija de la cuenta de
 * la plataforma: el dinero entra ahí y Whop aparta nuestra comisión en cada pago.
 *
 * El acceso se activa solo desde `syncPayment` y `syncMembership`, que leen el estado
 * actual en Whop. Nunca desde el redirect del navegador.
 *
 * PENDIENTE: evento `Purchase` del Pixel de Meta. Al iniciar el pago habría que guardar si
 * la persona dio consentimiento (`hasConsent()`) junto con `_fbp` y `_fbc`, porque el
 * webhook no trae cookies, y enviarlo desde `syncPayment` con el id del pago como `eventId`.
 */
import type { Plan, Prisma } from "@/src/generated/prisma/client";

import { UserError } from "../action";
import { prisma } from "../db";
import { appUrl } from "../email";
import { paymentAmounts, paymentStatus, subscriptionStatus, type WhopFee, type WhopPayment } from "./whop-rules";

type Membership = {
  id: string;
  status: string;
  current_period_start: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  manage_url: string | null;
  metadata: Record<string, unknown> | null;
  account: { id: string } | null;
};

const PERIOD_DAYS = { MONTHLY: 30, QUARTERLY: 90, YEARLY: 365, ONE_TIME: null } as const;

/** La clave real tiene prioridad. Con solo la de pruebas, nadie paga dinero de verdad. */
export function whopEnvironment() {
  // Sin webhook la persona pagaría y nunca recibiría su acceso.
  if (!process.env.WHOP_WEBHOOK_SECRET) return null;
  if (process.env.WHOP_API_KEY) {
    return { key: process.env.WHOP_API_KEY, base: "https://api.whop.com/api/v1", sandbox: false };
  }
  if (process.env.WHOP_SANDBOX_API_KEY) {
    return { key: process.env.WHOP_SANDBOX_API_KEY, base: "https://sandbox-api.whop.com/api/v1", sandbox: true };
  }
  return null;
}

async function whop<T>(method: "GET" | "POST" | "PATCH", path: string, body?: object): Promise<T> {
  const environment = whopEnvironment();
  if (!environment) throw new UserError("Los pagos en línea no están configurados.");
  let response: Response;
  try {
    response = await fetch(environment.base + path, {
      method,
      headers: {
        Authorization: `Bearer ${environment.key}`,
        "Content-Type": "application/json",
        "Api-Version-Date": "2026-12-23",
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.error(`Whop ${method} ${path}`, error);
    throw new UserError("Whop no responde. Inténtalo de nuevo en unos minutos.");
  }
  if (!response.ok) {
    console.error(`Whop ${method} ${path}: ${response.status}`, (await response.text()).slice(0, 500));
    throw new UserError("Whop rechazó la operación. Inténtalo de nuevo o avisa al equipo de la plataforma.");
  }
  return response.json() as Promise<T>;
}

/** Cuenta de cobro de la comunidad, solo si está lista en el entorno actual. */
export async function connectedAccount(communityId: string) {
  const environment = whopEnvironment();
  if (!environment) return null;
  const config = await prisma.paymentConfig.findUnique({ where: { communityId } });
  if (!config?.enabled || config.provider !== "WHOP" || config.sandbox !== environment.sandbox || !config.collectorId) return null;
  return { id: config.collectorId, sandbox: config.sandbox, feePercent: config.platformFeeBps / 100 };
}

export async function connectAccount(
  community: { id: string; name: string; countryCode: string; currency: string },
  ownerEmail: string,
) {
  const environment = whopEnvironment();
  if (!environment) throw new UserError("Los pagos en línea no están configurados.");
  const config = await prisma.paymentConfig.upsert({
    where: { communityId: community.id },
    create: { communityId: community.id, countryCode: community.countryCode, currency: community.currency },
    update: {},
  });
  // Con el mismo external_id y correo, Whop devuelve la cuenta que ya existe.
  const account = await whop<{ id: string }>("POST", "/accounts", {
    email: ownerEmail,
    title: community.name,
    external_id: community.id,
    country: community.countryCode,
  });
  await whop("PATCH", `/accounts/${account.id}/fees`, {
    markups: { payments: { percentage: config.platformFeeBps / 100, fixed: 0 } },
  });
  await prisma.$transaction([
    prisma.paymentConfig.update({
      where: { id: config.id },
      data: { provider: "WHOP", mode: "CONNECT", collectorId: account.id, sandbox: environment.sandbox, enabled: true },
    }),
    // Los productos pertenecen a una cuenta: si cambió, hay que crearlos de nuevo.
    ...(config.collectorId === account.id
      ? []
      : [prisma.plan.updateMany({ where: { communityId: community.id }, data: { providerProductId: null } })]),
  ]);
}

export async function checkoutUrl(accountId: string, plan: Plan, subscriptionId: string, returnPath: string) {
  let productId = plan.providerProductId;
  if (!productId) {
    const product = await whop<{ id: string }>("POST", "/products", { account_id: accountId, title: plan.name });
    productId = product.id;
    await prisma.plan.update({ where: { id: plan.id }, data: { providerProductId: productId } });
  }
  const amount = Number(plan.amount);
  const days = PERIOD_DAYS[plan.interval];
  const returnUrl = appUrl(returnPath);
  const checkout = await whop<{ purchase_url: string }>("POST", "/checkout_configurations", {
    account_id: accountId,
    metadata: { koru_subscription_id: subscriptionId },
    // Whop solo acepta https: en local la persona vuelve a mano.
    ...(returnUrl.startsWith("https://") && { redirect_url: returnUrl }),
    variant: {
      product_id: productId,
      title: plan.name,
      currency: plan.currency.toLowerCase(),
      ...(days
        ? { billing_type: "renewal", billing_period: days, initial_price: 0, renewal_price: amount }
        : { billing_type: "one_time", initial_price: amount }),
    },
  });
  return checkout.purchase_url;
}

/** Permiso temporal, limitado a una sola cuenta, para ver el saldo y retirar desde el navegador. */
export async function createWalletToken(accountId: string) {
  const { token } = await whop<{ token: string }>("POST", "/access_tokens", {
    account_id: accountId,
    scoped_actions: [
      "company:balance:read",
      "stats:read",
      "payout:withdraw_funds",
      "payout:destination:read",
      "payout:withdrawal:read",
      "payout:create_destination",
      "identity:read",
      "identity:write",
    ],
  });
  return token;
}

export async function manageUrl(membershipId: string) {
  return (await whop<Membership>("GET", `/memberships/${membershipId}`)).manage_url;
}

/** Corta ya un acceso sin renovación, como un pago único. */
export async function cancelNow(membershipId: string) {
  await whop("POST", `/memberships/${membershipId}/cancel`, {});
}

/**
 * Detiene los cobros futuros. La persona conserva lo que ya pagó hasta el fin del período.
 * shortcut: una llamada por suscripción, en paralelo; pasar a una cola si una comunidad supera unos cientos.
 */
export async function stopRenewals(where: Prisma.SubscriptionWhereInput) {
  const subscriptions = await prisma.subscription.findMany({
    where: {
      ...where,
      provider: "WHOP",
      providerSubscriptionId: { not: null },
      status: { in: ["ACTIVE", "PAST_DUE"] },
      cancelledAt: null,
      plan: { interval: { not: "ONE_TIME" } },
    },
    select: { id: true, providerSubscriptionId: true },
  });
  const results = await Promise.allSettled(
    subscriptions.map(async ({ id, providerSubscriptionId }) => {
      await whop("PATCH", `/memberships/${providerSubscriptionId}`, { cancel_at_period_end: true });
      await prisma.subscription.update({ where: { id }, data: { cancelledAt: new Date() } });
    }),
  );
  const failed = results.filter((result) => result.status === "rejected").length;
  if (failed > 0) {
    throw new UserError(`No pudimos detener ${failed} de ${subscriptions.length} cobros en Whop. Inténtalo de nuevo.`);
  }
}

/** Devuelve la suscripción de Koru Hub, o null si la membresía no es nuestra. */
async function findSubscription(membership: Membership) {
  const id = membership.metadata?.koru_subscription_id;
  if (typeof id !== "string" || !membership.account) return null;
  return prisma.subscription.findFirst({
    // La cuenta que cobró tiene que ser la de esa comunidad.
    where: { id, community: { paymentConfig: { provider: "WHOP", collectorId: membership.account.id } } },
    include: { plan: true, member: { include: { user: { select: { name: true } } } }, community: { select: { slug: true, name: true } } },
  });
}

export async function syncMembership(membershipId: string) {
  const membership = await whop<Membership>("GET", `/memberships/${membershipId}`);
  const subscription = await findSubscription(membership);
  if (!subscription) return null;
  const status = subscriptionStatus(membership.status);
  const ending = membership.cancel_at_period_end || status === "CANCELLED";

  await prisma.$transaction(async (tx) => {
    await tx.subscription.update({
      where: { id: subscription.id },
      data: {
        provider: "WHOP",
        providerSubscriptionId: membership.id,
        status,
        currentPeriodStart: membership.current_period_start && new Date(membership.current_period_start),
        currentPeriodEnd: membership.current_period_end && new Date(membership.current_period_end),
        cancelledAt: ending ? (subscription.cancelledAt ?? new Date()) : null,
      },
    });
    // Pagar no levanta una suspensión ni devuelve a quien salió: solo admite a quien esperaba.
    if (status === "ACTIVE") {
      await tx.communityMember.updateMany({
        where: { id: subscription.memberId, status: "PENDING" },
        data: { status: "ACTIVE", joinedAt: new Date() },
      });
    }
  });
  return subscription;
}

/** Devuelve false si Whop todavía no asentó la comisión: hay que volver a leer el pago. */
export async function syncPayment(paymentId: string) {
  const payment = await whop<WhopPayment>("GET", `/payments/${paymentId}`);
  if (!payment.membership_id) return true;
  const subscription = await syncMembership(payment.membership_id);
  if (!subscription) return true;

  const fees = await whop<{ data: WhopFee[] }>("GET", `/payments/${paymentId}/fees`);
  const amounts = paymentAmounts(payment, fees.data);
  const status = paymentStatus(payment);
  const previous = await prisma.payment.findUnique({ where: { providerPaymentId: payment.id } });
  const data = {
    status,
    amount: amounts.charged.amount,
    currency: amounts.charged.currency,
    commissionAmount: amounts.charged.commission,
    netAmount: amounts.charged.net,
    payerEmail: payment.customer_email,
    paymentMethod: payment.payment_method_type,
    paidAt: payment.paid_at && new Date(payment.paid_at),
    rawStatus: payment.substatus,
  };

  await prisma.$transaction(async (tx) => {
    const saved = await tx.payment.upsert({
      where: { providerPaymentId: payment.id },
      create: {
        ...data,
        provider: "WHOP",
        providerPaymentId: payment.id,
        communityId: subscription.communityId,
        userId: subscription.member.userId,
        subscriptionId: subscription.id,
      },
      update: data,
    });
    const entry = async (type: "PAYMENT" | "REFUND" | "DISPUTE", grossAmount: number, commissionAmount: number, netAmount: number, description: string) => {
      const values = { grossAmount, commissionAmount, netAmount, currency: "USD", description };
      await tx.ledgerEntry.upsert({
        where: { paymentId_type: { paymentId: saved.id, type } },
        create: { ...values, type, paymentId: saved.id, communityId: subscription.communityId },
        update: values,
      });
    };
    if (payment.paid_at) await entry("PAYMENT", amounts.gross, amounts.commission, amounts.net, subscription.plan.name);
    if (amounts.refunded > 0) await entry("REFUND", -amounts.refunded, 0, -amounts.refunded, `Reembolso de ${subscription.plan.name}`);
    if (status === "CHARGEBACK") await entry("DISPUTE", -amounts.gross, 0, -amounts.gross, `Disputa de ${subscription.plan.name}`);
    // Una disputa ganada devuelve el dinero.
    else await tx.ledgerEntry.deleteMany({ where: { paymentId: saved.id, type: "DISPUTE" } });

    if (status === "APPROVED" && previous?.status !== "APPROVED") {
      const owner = await tx.communityMember.findFirst({ where: { communityId: subscription.communityId, role: "OWNER" } });
      const { slug } = subscription.community;
      await tx.notification.createMany({
        data: [
          { userId: subscription.member.userId, title: `Pago recibido: tu plan ${subscription.plan.name} está activo`, href: `/community/${slug}` },
          ...(owner ? [{ userId: owner.userId, title: `${subscription.member.user.name} pagó el plan ${subscription.plan.name}`, href: `/community/${slug}/admin/plans` }] : []),
        ].map((notification) => ({ ...notification, communityId: subscription.communityId, type: "MEMBERSHIP" as const })),
      });
    }
  });
  return status !== "APPROVED" || amounts.hasCommission;
}
