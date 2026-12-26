import { createHmac, timingSafeEqual } from "node:crypto";

type Money = { currency: string; amount: string };

export type WhopPayment = {
  id: string;
  account_id: string | null;
  membership_id: string | null;
  status: string;
  substatus: string;
  total: Money | null;
  usd_total: Money | null;
  amount_after_fees: Money | null;
  refunded_amount: Money | null;
  payment_method_type: string | null;
  customer_email: string | null;
  paid_at: string | null;
};

export type WhopFee = { origin: string; amount: Money };

/** Firma Standard Webhooks. La llave es el secreto `ws_` completo, sin decodificar. */
export function verifySignature(headers: Headers, body: string, secret: string, nowSeconds = Date.now() / 1000) {
  const id = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const signatures = headers.get("webhook-signature");
  if (!id || !timestamp || !signatures || !(Math.abs(nowSeconds - Number(timestamp)) <= 300)) return false;
  const expected = createHmac("sha256", secret).update(`${id}.${timestamp}.${body}`).digest();
  return signatures.split(" ").some((entry) => {
    const [version, value] = entry.split(",");
    const received = Buffer.from(value ?? "", "base64");
    return version === "v1" && received.length === expected.length && timingSafeEqual(received, expected);
  });
}

export function subscriptionStatus(whopStatus: string) {
  if (["active", "trialing", "completed"].includes(whopStatus)) return "ACTIVE" as const;
  if (whopStatus === "canceled") return "CANCELLED" as const;
  if (whopStatus === "expired") return "EXPIRED" as const;
  if (whopStatus === "scheduled") return "PENDING" as const;
  return "PAST_DUE" as const;
}

const OPEN_DISPUTE = ["dispute_needs_response", "dispute_under_review", "dispute_lost", "dispute_closed", "open_dispute"];

export function paymentStatus({ status, substatus }: Pick<WhopPayment, "status" | "substatus">) {
  if (substatus === "refunded" || substatus === "auto_refunded") return "REFUNDED" as const;
  if (OPEN_DISPUTE.includes(substatus)) return "CHARGEBACK" as const;
  if (status === "paid") return "APPROVED" as const;
  if (substatus === "canceled" || status === "void") return "CANCELLED" as const;
  if (["failed", "blocked", "uncollectible", "price_too_low"].includes(substatus)) return "REJECTED" as const;
  return "PENDING" as const;
}

const round = (value: number) => Math.round(value * 100) / 100;

/** Montos en dólares, la moneda del saldo en Whop, más lo que se cobró en la moneda del plan. */
export function paymentAmounts(payment: WhopPayment, fees: WhopFee[]) {
  const total = payment.total;
  if (!total) throw new Error(`El pago ${payment.id} no informa su total.`);
  const charged = Number(total.amount);
  const gross = Number(total.currency === "usd" ? total.amount : payment.usd_total?.amount ?? 0);
  if (payment.paid_at && charged > 0 && !(gross > 0)) throw new Error(`El pago ${payment.id} no informa su total en dólares.`);
  const toUsd = (money: Money | null | undefined) => {
    const amount = Number(money?.amount ?? 0);
    if (!money || amount === 0 || money.currency === "usd") return round(amount);
    if (money.currency !== total.currency) throw new Error(`El pago ${payment.id} mezcla ${money.currency} y ${total.currency}.`);
    return round((amount * gross) / charged);
  };
  const commissionFee = fees.find((fee) => fee.origin === "application_fee");
  const commission = toUsd(commissionFee?.amount);
  const net = toUsd(payment.amount_after_fees);
  const toCharged = (usd: number) => (gross > 0 ? round((usd * charged) / gross) : 0);
  return {
    gross: round(gross),
    commission,
    hasCommission: Boolean(commissionFee),
    net,
    refunded: toUsd(payment.refunded_amount),
    charged: { currency: total.currency.toUpperCase(), amount: charged, commission: toCharged(commission), net: toCharged(net) },
  };
}
