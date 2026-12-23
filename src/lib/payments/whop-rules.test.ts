import { describe, expect, it } from "vitest";

import { paymentAmounts, paymentStatus, subscriptionStatus, verifySignature, type WhopPayment } from "./whop-rules";

// Ejemplo publicado en https://docs.whop.com/developer/guides/webhooks
const secret = "ws_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const body = '{"id":"msg_bQPHmO2eBnHYtWWuxAN9K3Xd","type":"payment.succeeded","api_version":"v1"}';
const sentAt = 1786381404;
const headers = new Headers({
  "webhook-id": "msg_bQPHmO2eBnHYtWWuxAN9K3Xd",
  "webhook-timestamp": String(sentAt),
  "webhook-signature": "v1,046B11XXOpx7zrQSTM+XYW8FwYZ+NqHCuvMDAF5Wr/A=",
});

const payment = (changes: Partial<WhopPayment> = {}): WhopPayment => ({
  id: "pay_1",
  account_id: "biz_1",
  membership_id: "mem_1",
  status: "paid",
  substatus: "succeeded",
  total: { currency: "usd", amount: "30.00" },
  usd_total: { currency: "usd", amount: "30.00" },
  amount_after_fees: { currency: "usd", amount: "24.98" },
  refunded_amount: { currency: "usd", amount: "0.00" },
  payment_method_type: "card",
  customer_email: null,
  paid_at: null,
  ...changes,
});

describe("verifySignature", () => {
  it("acepta el ejemplo oficial y rechaza cuerpo, secreto o fecha alterados", () => {
    expect(verifySignature(headers, body, secret, sentAt)).toBe(true);
    expect(verifySignature(headers, `${body} `, secret, sentAt)).toBe(false);
    expect(verifySignature(headers, body, "ws_otro", sentAt)).toBe(false);
    expect(verifySignature(headers, body, secret, sentAt + 301)).toBe(false);
    expect(verifySignature(new Headers(), body, secret, sentAt)).toBe(false);
  });
});

describe("estados", () => {
  it("solo da acceso con membresías vigentes", () => {
    expect(["active", "trialing", "completed"].map(subscriptionStatus)).toEqual(["ACTIVE", "ACTIVE", "ACTIVE"]);
    expect(["canceled", "expired", "past_due", "desconocido"].map(subscriptionStatus)).toEqual(["CANCELLED", "EXPIRED", "PAST_DUE", "PAST_DUE"]);
  });

  it("distingue reembolsos y disputas de un pago aprobado", () => {
    expect(paymentStatus({ status: "paid", substatus: "succeeded" })).toBe("APPROVED");
    expect(paymentStatus({ status: "paid", substatus: "partially_refunded" })).toBe("APPROVED");
    expect(paymentStatus({ status: "paid", substatus: "refunded" })).toBe("REFUNDED");
    expect(paymentStatus({ status: "paid", substatus: "dispute_lost" })).toBe("CHARGEBACK");
    expect(paymentStatus({ status: "paid", substatus: "dispute_won" })).toBe("APPROVED");
    expect(paymentStatus({ status: "open", substatus: "failed" })).toBe("REJECTED");
  });
});

describe("paymentAmounts", () => {
  it("separa comisión y neto", () => {
    const fees = [{ origin: "application_fee", amount: { currency: "usd", amount: "3.00" } }];
    expect(paymentAmounts(payment(), fees)).toEqual({ currency: "USD", gross: 30, commission: 3, hasCommission: true, net: 24.98, refunded: 0 });
    expect(paymentAmounts(payment(), []).hasCommission).toBe(false);
  });

  it("convierte a la moneda del plan lo que Whop informa en dólares", () => {
    const clp = payment({ total: { currency: "clp", amount: "30000" } });
    const fees = [{ origin: "application_fee", amount: { currency: "usd", amount: "3.00" } }];
    expect(paymentAmounts(clp, fees)).toMatchObject({ currency: "CLP", gross: 30000, commission: 3000, net: 24980 });
  });
});
