import crypto from 'node:crypto';
import type { SmartCareDb } from './db.ts';
import { runManagerWorkflow, type PlannerOverride } from './orchestrator.ts';
import type { NormalizedEvent } from './types.ts';

export function verifyWhatsAppSignature(rawBody: string, signatureHeader: string | undefined): boolean {
  const appSecret = process.env.WHATSAPP_APP_SECRET?.trim();
  if (!appSecret) {
    // When WHATSAPP_APP_SECRET is not configured, live Meta webhook verification is disabled;
    // internal signed test payloads use the ephemeral test secret check only if explicitly passed.
    return false;
  }
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const provided = signatureHeader.slice('sha256='.length);
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(provided, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export interface WhatsAppCloudWebhookPayload {
  object?: string;
  entry?: Array<{
    id?: string;
    changes?: Array<{
      field?: string;
      value?: {
        messaging_product?: string;
        metadata?: { display_phone_number?: string; phone_number_id?: string };
        contacts?: Array<{ profile?: { name?: string }; wa_id?: string }>;
        messages?: Array<{
          from: string;
          id: string;
          timestamp?: string;
          type?: string;
          text?: { body?: string };
        }>;
      };
    }>;
  }>;
}

export function normalizeWhatsAppEvents(
  payload: WhatsAppCloudWebhookPayload,
  businessId = 'biz_vesper'
): NormalizedEvent[] {
  const events: NormalizedEvent[] = [];
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value;
      if (!value?.messages) continue;
      const contactName = value.contacts?.[0]?.profile?.name;
      for (const msg of value.messages) {
        if (!msg.from || !msg.id) continue;
        const normalizedPhone = msg.from.startsWith('+') ? msg.from : `+${msg.from}`;
        events.push({
          eventId: `WA-${msg.id}`,
          businessId,
          channel: 'whatsapp',
          externalMessageId: msg.id,
          channelIdentifier: normalizedPhone,
          customerName: contactName,
          messageText: msg.text?.body || '',
          receivedAt: new Date().toISOString(),
          metadata: {
            phoneNumberId: value.metadata?.phone_number_id,
            rawFrom: msg.from,
          },
        });
      }
    }
  }
  return events;
}

export async function sendWhatsAppCloudReply(toPhone: string, bodyText: string): Promise<{ sent: boolean; reason?: string }> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!token || !phoneId) {
    return {
      sent: false,
      reason: 'WHATSAPP_ACCESS_TOKEN or WHATSAPP_PHONE_NUMBER_ID not configured; response saved to DB only.',
    };
  }

  const resp = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(phoneId)}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: toPhone.replace(/^\+/, ''),
      type: 'text',
      text: { body: bodyText },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    return { sent: false, reason: `WhatsApp Cloud API error (${resp.status}): ${errText}` };
  }
  return { sent: true };
}

export async function processWhatsAppWebhookPayload(
  db: SmartCareDb,
  payload: WhatsAppCloudWebhookPayload,
  options?: { businessId?: string; plannerOverride?: PlannerOverride; sendOutbound?: boolean }
) {
  const events = normalizeWhatsAppEvents(payload, options?.businessId ?? 'biz_vesper');
  const results: Array<Record<string, unknown>> = [];

  for (const ev of events) {
    const res = await runManagerWorkflow(db, ev, { plannerOverride: options?.plannerOverride });
    let outboundStatus: { sent: boolean; reason?: string } = { sent: false, reason: 'Outbound skipped' };
    if (!res.duplicate && options?.sendOutbound !== false && ev.channelIdentifier) {
      outboundStatus = await sendWhatsAppCloudReply(ev.channelIdentifier, res.reply);
    }
    results.push({
      external_message_id: ev.externalMessageId,
      duplicate: res.duplicate,
      task_id: (res.task as Record<string, unknown> | undefined)?.id ?? null,
      reply: res.reply,
      outbound: outboundStatus,
    });
  }

  return { processed: results.length, results };
}
