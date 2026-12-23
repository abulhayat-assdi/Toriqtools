import { createHash } from 'crypto';

const PIXEL_ID = process.env.FB_PIXEL_ID;
const ACCESS_TOKEN = process.env.FB_CAPI_ACCESS_TOKEN;
const TEST_EVENT_CODE = process.env.FB_CAPI_TEST_EVENT_CODE;
const API_VERSION = 'v25.0';
const META_COOKIE_FORMAT = /^fb\.\d+\.\d{13}\.[\w-]+$/;

function validMetaCookie(value: string | undefined): string | undefined {
  return value && value.length <= 1024 && META_COOKIE_FORMAT.test(value) ? value : undefined;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Normalizes a BD phone (01XXXXXXXXX) to E.164 digits (8801XXXXXXXXX) and hashes it per Meta spec. */
function hashPhone(phone: string): string {
  let digits = phone.replace(/\D/g, '');
  if (digits.startsWith('0')) digits = '880' + digits.slice(1);
  return sha256(digits);
}

export type PurchaseEventInput = {
  orderId: string;
  total: number;
  phone: string;
  customerName: string;
  clientIp?: string;
  userAgent?: string;
  eventSourceUrl: string;
  fbp?: string;
  fbc?: string;
  contents: Array<{ id: string; quantity: number; item_price: number }>;
};

/**
 * Sends a server-side Purchase event to Meta Conversions API.
 *
 * Deduplication: `event_id` is set to `orderId`. The thank-you page pushes
 * the same `event_id` into the dataLayer, and GTM forwards it to the browser
 * pixel via `fbq('track', 'Purchase', {...}, { eventID: orderId })`.
 * Meta sees matching event_name + event_id and counts the purchase only once.
 *
 * Never throws — tracking must not break order creation.
 */
export async function sendPurchaseEvent(input: PurchaseEventInput): Promise<boolean> {
  if (!PIXEL_ID || !ACCESS_TOKEN || !Number.isFinite(input.total) || input.total <= 0) return false;

  const nameParts = input.customerName.trim().split(/\s+/);
  const fbp = validMetaCookie(input.fbp);
  const fbc = validMetaCookie(input.fbc);
  const userData: Record<string, unknown> = {
    ph: [hashPhone(input.phone)],
    ...(nameParts[0] && { fn: [sha256(nameParts[0].toLowerCase())] }),
    ...(nameParts.length > 1 && { ln: [sha256(nameParts[nameParts.length - 1].toLowerCase())] }),
    ...(input.clientIp && input.clientIp !== 'unknown' && { client_ip_address: input.clientIp }),
    ...(input.userAgent && { client_user_agent: input.userAgent }),
    ...(fbp && { fbp }),
    ...(fbc && { fbc }),
  };

  const body = {
    data: [
      {
        event_name: 'Purchase',
        event_time: Math.floor(Date.now() / 1000),
        event_id: input.orderId,
        action_source: 'website',
        event_source_url: input.eventSourceUrl,
        user_data: userData,
        custom_data: {
          currency: 'BDT',
          value: input.total,
          content_type: 'product',
          content_ids: input.contents.map((item) => item.id),
          contents: input.contents,
          num_items: input.contents.reduce((acc, c) => acc + c.quantity, 0),
        },
      },
    ],
    ...(TEST_EVENT_CODE && { test_event_code: TEST_EVENT_CODE }),
  };

  try {
    const res = await fetch(
      `https://graph.facebook.com/${API_VERSION}/${PIXEL_ID}/events`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ACCESS_TOKEN}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      }
    );
    const result: { events_received?: number; error?: { code?: number; error_subcode?: number }; fbtrace_id?: string } =
      await res.json();
    if (!res.ok || result.events_received !== 1) {
      console.error('[META-CAPI] Purchase was not accepted', {
        status: res.status,
        code: result.error?.code,
        subcode: result.error?.error_subcode,
        traceId: result.fbtrace_id,
      });
      return false;
    }
    return true;
  } catch (err) {
    console.error('[META-CAPI] Purchase request failed:', err instanceof Error ? err.name : 'UnknownError');
    return false;
  }
}
