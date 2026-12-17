const DEFAULT_GRAPH_VERSION = 'v23.0';

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return /^\d{8,15}$/.test(digits) ? digits : '';
}

export function createWhatsAppMessageSender({
  accessToken = process.env.WHATSAPP_ACCESS_TOKEN,
  phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID,
  graphVersion = process.env.WHATSAPP_GRAPH_API_VERSION || DEFAULT_GRAPH_VERSION,
  fetchImpl = globalThis.fetch
} = {}) {
  return async function sendTextMessage({ to, body }) {
    const recipient = normalizePhone(to);
    const message = typeof body === 'string' ? body.trim() : '';
    if (!accessToken || !phoneNumberId) {
      throw Object.assign(new Error('WhatsApp Cloud API credentials are not configured.'), { code: 'WHATSAPP_NOT_CONFIGURED' });
    }
    if (!recipient) throw Object.assign(new Error('A valid international recipient number is required.'), { code: 'INVALID_WHATSAPP_RECIPIENT' });
    if (!message || message.length > 4096) {
      throw Object.assign(new Error('Message text must contain between 1 and 4096 characters.'), { code: 'INVALID_WHATSAPP_MESSAGE' });
    }
    if (typeof fetchImpl !== 'function') throw Object.assign(new Error('HTTP transport is unavailable.'), { code: 'WHATSAPP_TRANSPORT_UNAVAILABLE' });

    const response = await fetchImpl(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipient,
        type: 'text',
        text: { preview_url: false, body: message }
      }),
      signal: AbortSignal.timeout(15000)
    });

    let result;
    try { result = await response.json(); } catch { result = null; }
    if (!response.ok) {
      const providerCode = String(result?.error?.code || '');
      const error = new Error('WhatsApp could not send the message.');
      error.code = 'WHATSAPP_PROVIDER_ERROR';
      error.providerCode = providerCode;
      error.status = response.status;
      throw error;
    }
    const messageId = result?.messages?.[0]?.id;
    if (typeof messageId !== 'string' || !messageId) {
      throw Object.assign(new Error('WhatsApp returned no message identifier.'), { code: 'WHATSAPP_INVALID_PROVIDER_RESPONSE' });
    }
    return { messageId, recipient, provider: 'whatsapp-cloud-api' };
  };
}
