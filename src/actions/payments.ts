"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { run, UserError, type ActionResult } from "@/src/lib/action";
import { getMembership, requireCommunity, requirePermission } from "@/src/lib/auth/guards";
import { isPlatformOwner } from "@/src/lib/auth/platform";
import { requireUser } from "@/src/lib/auth/session";
import { audit } from "@/src/lib/community";
import { prisma } from "@/src/lib/db";
import { paymentsEnabled } from "@/src/lib/organization";
import { connectAccount, connectedAccount, createWalletToken, manageUrl, whopEnvironment } from "@/src/lib/payments/whop";

/** La cuenta de cobro queda a nombre del dueño: nadie más la conecta ni retira. */
async function payoutContext(formData: FormData) {
  const context = await requirePermission(z.string().parse(formData.get("slug")), "billing.manage");
  if (context.member.role !== "OWNER") throw new UserError("Solo la persona dueña gestiona la cuenta de cobro.");
  if (!paymentsEnabled(context.community.organizationType)) {
    throw new UserError("Las instituciones no tienen planes de pago.");
  }
  return context;
}

export async function connectPayments(_: ActionResult, formData: FormData): Promise<ActionResult> {
  return run(async () => {
    const { community, user } = await payoutContext(formData);
    // En pruebas cualquiera entra con una tarjeta falsa, así que no se ofrece a los clientes.
    if (whopEnvironment()?.sandbox && !isPlatformOwner(user)) {
      throw new UserError("Los pagos en línea todavía están en pruebas.");
    }
    await connectAccount(community, user.email);
    await prisma.$transaction((tx) =>
      audit(tx, {
        communityId: community.id,
        actorId: user.id,
        action: "payments.connected",
        targetType: "PaymentConfig",
      }),
    );
    revalidatePath(`/community/${community.slug}`, "layout");
    return "Cobros activados.";
  });
}

export async function walletToken(slug: string): Promise<{ token?: string; error?: string }> {
  let token: string | undefined;
  const result = await run(async () => {
    const formData = new FormData();
    formData.set("slug", z.string().parse(slug));
    const { community } = await payoutContext(formData);
    const account = await connectedAccount(community.id);
    if (!account) throw new UserError("Primero activa los cobros.");
    token = await createWalletToken(account.id);
  });
  return { token, error: result?.error };
}

export async function manageSubscription(_: ActionResult, formData: FormData): Promise<ActionResult> {
  return run(async () => {
    const community = await requireCommunity(z.string().parse(formData.get("slug")));
    await requireUser();
    const member = await getMembership(community.id);
    const subscription = member && (await prisma.subscription.findFirst({
      where: {
        id: z.string().parse(formData.get("subscriptionId")),
        memberId: member.id,
        provider: "WHOP",
        providerSubscriptionId: { not: null },
      },
    }));
    const url = subscription?.providerSubscriptionId && (await manageUrl(subscription.providerSubscriptionId));
    if (!url) throw new UserError("No encontramos esa suscripción en Whop.");
    redirect(url);
  });
}
