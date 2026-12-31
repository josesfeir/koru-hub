import { Clock, CreditCard } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { createPlan, reviewSubscription, setDollarPrice, togglePlan } from "@/src/actions/admin-plans";
import { connectPayments } from "@/src/actions/payments";
import { ActionForm } from "@/src/components/action-form";
import { Avatar, EmptyState, Field, PageHeading, SubmitButton } from "@/src/components/ui";
import { Wallet } from "@/src/components/wallet";
import { requirePagePermission } from "@/src/lib/auth/guards";
import { can } from "@/src/lib/auth/permissions";
import { prisma } from "@/src/lib/db";
import { formatDate, formatMoney, intervalLabels } from "@/src/lib/format";
import { isPlatformOwner } from "@/src/lib/auth/platform";
import { paymentsEnabled } from "@/src/lib/organization";
import { connectedAccount, whopEnvironment } from "@/src/lib/payments/whop";

export const metadata: Metadata = { title: "Planes y pagos" };

const statusLabels: Record<string, string> = {
  PENDING: "Por activar",
  ACTIVE: "Activa",
  CANCELLED: "Cancelada",
  EXPIRED: "Vencida",
  PAUSED: "En pausa",
  PAST_DUE: "Con atraso",
};

const paymentLabels: Record<string, string> = {
  PENDING: "Pendiente",
  APPROVED: "Pagado",
  REJECTED: "Rechazado",
  REFUNDED: "Reembolsado",
  CHARGEBACK: "En disputa",
  CANCELLED: "Cancelado",
};

export default async function PlansPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { community, member, user } = await requirePagePermission(slug, "billing.read");
  if (!paymentsEnabled(community.organizationType)) redirect(`/community/${slug}/admin`);
  const canManage = can(member.role, "billing.manage");
  const [plans, subscriptions, account, totals, payments] = await Promise.all([
    prisma.plan.findMany({
      where: { communityId: community.id },
      include: { _count: { select: { subscriptions: { where: { status: "ACTIVE" } } } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.subscription.findMany({
      where: { communityId: community.id, status: { in: ["PENDING", "ACTIVE"] } },
      include: { plan: true, member: { include: { user: { select: { name: true, email: true, image: true } } } } },
      orderBy: [{ status: "desc" }, { createdAt: "desc" }],
      take: 100,
    }),
    connectedAccount(community.id),
    prisma.ledgerEntry.groupBy({
      by: ["currency"],
      where: { communityId: community.id },
      _sum: { grossAmount: true, commissionAmount: true, netAmount: true },
    }),
    prisma.payment.findMany({
      where: { communityId: community.id, paidAt: { not: null } },
      include: { user: { select: { name: true } }, subscription: { select: { plan: { select: { name: true } } } }, ledgerEntries: { where: { type: "PAYMENT" } } },
      orderBy: { paidAt: "desc" },
      take: 50,
    }),
  ]);
  const environment = whopEnvironment();
  const isOwner = member.role === "OWNER";
  const canConnect = isOwner && environment && (!environment.sandbox || isPlatformOwner(user));
  const money = (amount: unknown, currency: string) => formatMoney(Number(amount ?? 0), currency, community.locale);

  return (
    <>
      <PageHeading title="Planes y pagos" description="Todos los montos están en dólares (USD)." />
      <section className="panel pending-note" style={{ marginBottom: 20 }}>
        {account ? <CreditCard size={20} aria-hidden /> : <Clock size={20} aria-hidden />}
        <div className="stack">
          <div>
            <h2>{account ? "Cobros activos con Whop" : "Cobros en línea sin activar"}</h2>
            <p className="small muted">
              {account
                ? `Tus miembros pagan en línea y su acceso se activa solo. La plataforma retiene el ${account.feePercent}% de cada pago y Whop descuenta sus tarifas. Antes del primer retiro tienes que verificar tu identidad.`
                : "Aquí no se cobra dinero todavía. Tus miembros solicitan un plan y tú activas el acceso después de recibir el pago por tu cuenta."}
            </p>
            {environment?.sandbox && (account || canConnect) && (
              <p className="small"><strong>Modo de prueba:</strong> los pagos no son reales.</p>
            )}
          </div>
          {!account && canConnect && (
            <ActionForm action={connectPayments} fields={{ slug }} confirm="Crearemos en Whop una cuenta de cobro con el nombre de tu comunidad y tu correo. ¿Continuar?">
              <SubmitButton small>Activar cobros con Whop</SubmitButton>
            </ActionForm>
          )}
        </div>
      </section>
      {account && isOwner && <Wallet slug={slug} accountId={account.id} sandbox={account.sandbox} />}
      {totals.map(({ currency, _sum }) => {
        const gross = Number(_sum.grossAmount ?? 0);
        const commission = Number(_sum.commissionAmount ?? 0);
        const net = Number(_sum.netAmount ?? 0);
        return (
          <section className="metric-strip" aria-label={`Ingresos en ${currency}`} key={currency}>
            <div><span>Cobrado</span><strong>{money(gross, currency)}</strong></div>
            <div><span>Comisión de la plataforma</span><strong>{money(commission, currency)}</strong></div>
            <div><span>Tarifas de Whop</span><strong>{money(gross - commission - net, currency)}</strong></div>
            <div><span>Para ti</span><strong>{money(net, currency)}</strong></div>
          </section>
        );
      })}
      <div className="two-col">
        <section className="panel">
          <h2 style={{ marginBottom: 8 }}>Planes</h2>
          {plans.length === 0 && <p className="small muted">Crea un plan para vender acceso a tu comunidad o a un curso.</p>}
          {plans.map((plan) => (
            <div className="plan-row" key={plan.id}>
              <div>
                <strong>{plan.name}</strong>
                <p className="small muted">
                  {plan.currency === "USD" ? `${money(plan.amount, "USD")} ${intervalLabels[plan.interval]}` : "Escribe su precio en dólares para volver a venderlo"} · {plan._count.subscriptions} activas
                </p>
              </div>
              {canManage && plan.currency !== "USD" && (
                <ActionForm action={setDollarPrice} fields={{ slug, planId: plan.id }} className="row">
                  <input name="amount" type="number" min={1} step="any" required placeholder="USD" aria-label={`Precio en dólares de ${plan.name}`} style={{ width: 90 }} />
                  <SubmitButton small>Guardar</SubmitButton>
                </ActionForm>
              )}
              {canManage && plan.currency === "USD" && (
                <ActionForm action={togglePlan} fields={{ slug, planId: plan.id }} quiet>
                  <SubmitButton small variant="quiet">{plan.active ? "Desactivar" : "Activar"}</SubmitButton>
                </ActionForm>
              )}
            </div>
          ))}
        </section>
        {canManage && (
          <section className="panel">
            <h2 style={{ marginBottom: 12 }}>Plan nuevo</h2>
            <ActionForm action={createPlan} fields={{ slug }} className="stack" resetOnSuccess>
              <Field label="Nombre"><input name="name" required maxLength={60} /></Field>
              <Field label="Descripción"><textarea name="description" maxLength={500} style={{ minHeight: 70 }} /></Field>
              <div className="form-grid">
                <Field label={"Precio (USD)"}><input name="amount" type="number" min={1} step="any" required /></Field>
                <Field label="Frecuencia">
                  <select name="interval" defaultValue="MONTHLY">
                    <option value="MONTHLY">Mensual</option>
                    <option value="QUARTERLY">Trimestral</option>
                    <option value="YEARLY">Anual</option>
                    <option value="ONE_TIME">Pago único</option>
                  </select>
                </Field>
              </div>
              <div><SubmitButton>Crear plan</SubmitButton></div>
            </ActionForm>
          </section>
        )}
      </div>

      <section className="panel panel--flush" style={{ marginTop: 20 }}>
        <h2 style={{ padding: "18px 16px 6px" }}>Suscripciones</h2>
        {subscriptions.length === 0 ? (
          <EmptyState title="Aún no hay suscripciones" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Persona</th><th>Plan</th><th>Estado</th><th>Vence</th><th>Acciones</th></tr></thead>
              <tbody>
                {subscriptions.map((subscription) => (
                  <tr key={subscription.id}>
                    <td>
                      <span className="person">
                        <Avatar name={subscription.member.user.name} image={subscription.member.user.image} size="small" />
                        <span><strong>{subscription.member.user.name}</strong><small>{subscription.member.user.email}</small></span>
                      </span>
                    </td>
                    <td>{subscription.plan.name}</td>
                    <td><span className={`tag${subscription.status === "ACTIVE" ? " tag--ok" : " tag--copper"}`}>{subscription.status === "PENDING" && subscription.provider === "WHOP" ? "Pago sin completar" : subscription.cancelledAt ? "No se renueva" : statusLabels[subscription.status]}</span></td>
                    <td className="small muted">{subscription.currentPeriodEnd ? formatDate(subscription.currentPeriodEnd, community.timezone) : "Sin vencimiento"}</td>
                    <td>
                      {canManage && (
                        <div className="row">
                          {subscription.status === "PENDING" && (
                            <ActionForm action={reviewSubscription} fields={{ slug, subscriptionId: subscription.id, decision: "activate" }} confirm="¿Confirmas que recibiste el pago por fuera de la plataforma?" quiet>
                              <SubmitButton small>Activar</SubmitButton>
                            </ActionForm>
                          )}
                          {!subscription.cancelledAt && (
                            <ActionForm action={reviewSubscription} fields={{ slug, subscriptionId: subscription.id, decision: "cancel" }} confirm="¿Cancelar esta suscripción?">
                              <SubmitButton small variant="quiet">Cancelar</SubmitButton>
                            </ActionForm>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {payments.length > 0 && (
        <section className="panel panel--flush" style={{ marginTop: 20 }}>
          <h2 style={{ padding: "18px 16px 6px" }}>Últimos pagos</h2>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Fecha</th><th>Persona</th><th>Plan</th><th>Pagó</th><th>Comisión</th><th>Para ti</th><th>Estado</th></tr></thead>
              <tbody>
                {payments.map(({ ledgerEntries: [entry], ...payment }) => (
                  <tr key={payment.id}>
                    <td className="small muted">{formatDate(payment.paidAt!, community.timezone)}</td>
                    <td>{payment.user.name}</td>
                    <td>{payment.subscription?.plan.name}</td>
                    <td>{money(entry?.grossAmount, "USD")}</td>
                    <td>{money(entry?.commissionAmount, "USD")}</td>
                    <td>{money(entry?.netAmount, "USD")}</td>
                    <td><span className={`tag${payment.status === "APPROVED" ? " tag--ok" : " tag--copper"}`}>{paymentLabels[payment.status]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
