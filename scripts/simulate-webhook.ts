/**
 * Pretend to be the payment provider finishing a "slow" payment.
 *   npm run simulate:webhook -- <orderId> [succeeded|failed]
 * Fetches the order to get its providerRef, signs the body exactly like the
 * provider would, and POSTs it to /payments/webhook.
 */
import '../src/config/load-env';
import { sign } from '../src/payments/webhook-signature';

async function main() {
  const [orderId, status = 'succeeded'] = process.argv.slice(2);
  if (!orderId) throw new Error('usage: npm run simulate:webhook -- <orderId> [succeeded|failed]');
  const base = process.env.API_URL ?? `http://localhost:${process.env.PORT ?? 4200}`;
  const secret = process.env.PAYMENT_WEBHOOK_SECRET ?? 'dev-webhook-secret';

  const order = (await (await fetch(`${base}/orders/${orderId}`)).json()) as { payment?: { providerRef: string } | null; status: string };
  if (!order.payment) throw new Error(`Order ${orderId} has no payment yet (status ${order.status}). Wait for PAYMENT_PENDING.`);

  const body = JSON.stringify({ orderId, providerRef: order.payment.providerRef, status });
  const ts = Math.floor(Date.now() / 1000);
  const res = await fetch(`${base}/payments/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-timestamp': String(ts), 'x-signature': sign(secret, ts, body) },
    body,
  });
  console.log(res.status, await res.text());
}

main().catch((e) => { console.error(e.message); process.exit(1); });
