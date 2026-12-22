const DEFAULT_GRAPH_VERSION = 'v27.0';

export function normalizeWhatsAppPhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (/^0\d{10}$/.test(digits)) digits = '234' + digits.slice(1);
  else if (digits.startsWith('00')) digits = digits.slice(2);
  return /^\d{8,15}$/.test(digits) && !digits.startsWith('0') ? digits : '';
}

function credentials({ accessToken, phoneNumberId, graphVersion, fetchImpl }) {
  if (!accessToken || !phoneNumberId) throw Object.assign(new Error('WhatsApp Cloud API credentials are not configured.'), { code: 'WHATSAPP_NOT_CONFIGURED' });
  if (typeof fetchImpl !== 'function') throw Object.assign(new Error('HTTP transport is unavailable.'), { code: 'WHATSAPP_TRANSPORT_UNAVAILABLE' });
  return { url: `https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' } };
}

async function postMessage(config, payload) {
  const response = await config.fetchImpl(config.url, {
    method: 'POST',
    headers: config.headers,
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...payload }),
    signal: AbortSignal.timeout(15000)
  });
  let result;
  try { result = await response.json(); } catch { result = null; }
  if (!response.ok) {
    const error = new Error('WhatsApp could not send the message.');
    error.code = 'WHATSAPP_PROVIDER_ERROR';
    error.providerCode = String(result?.error?.code || '');
    error.status = response.status;
    throw error;
  }
  const messageId = result?.messages?.[0]?.id;
  if (typeof messageId !== 'string' || !messageId) {
    throw Object.assign(new Error('WhatsApp returned no message identifier.'), { code: 'WHATSAPP_INVALID_PROVIDER_RESPONSE' });
  }
  return { messageId, provider: 'whatsapp-cloud-api' };
}

export function createWhatsAppMessageSender({
  accessToken = process.env.WHATSAPP_ACCESS_TOKEN,
  phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID,
  graphVersion = process.env.WHATSAPP_GRAPH_API_VERSION || DEFAULT_GRAPH_VERSION,
  fetchImpl = globalThis.fetch
} = {}) {
  const sendTextMessage = async ({ to, body }) => {
    const ready = credentials({ accessToken, phoneNumberId, graphVersion, fetchImpl });
    const recipient = normalizeWhatsAppPhone(to);
    const message = typeof body === 'string' ? body.trim() : '';
    if (!recipient) throw Object.assign(new Error('A valid international recipient number is required.'), { code: 'INVALID_WHATSAPP_RECIPIENT' });
    if (!message || message.length > 4096) {
      throw Object.assign(new Error('Message text must contain between 1 and 4096 characters.'), { code: 'INVALID_WHATSAPP_MESSAGE' });
    }
    const result = await postMessage({ ...ready, fetchImpl }, {
      to: recipient,
      type: 'text',
      text: { preview_url: false, body: message }
    });
    return { ...result, recipient, phoneNumberId };
  };
  sendTextMessage.sendTemplateMessage = async ({ to, name, languageCode = process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en_US', parameters = [] }) => {
    const recipient = normalizeWhatsAppPhone(to);
    if (!recipient) throw Object.assign(new Error('A valid international recipient number is required.'), { code: 'INVALID_WHATSAPP_RECIPIENT' });
    if (typeof name !== 'string' || !/^[a-z0-9_]{1,512}$/.test(name)) throw Object.assign(new Error('A valid approved WhatsApp template name is required.'), { code: 'INVALID_WHATSAPP_TEMPLATE' });
    if (!Array.isArray(parameters) || parameters.length > 10 || parameters.some(value => typeof value !== 'string' || value.length > 1024)) throw Object.assign(new Error('Invalid WhatsApp template parameters.'), { code: 'INVALID_WHATSAPP_TEMPLATE_PARAMETERS' });
    const ready = credentials({ accessToken, phoneNumberId, graphVersion, fetchImpl });
    const result = await postMessage({ ...ready, fetchImpl }, {
      to: recipient,
      type: 'template',
      template: {
        name,
        language: { code: languageCode },
        ...(parameters.length ? { components: [{ type: 'body', parameters: parameters.map(text => ({ type: 'text', text })) }] } : {})
      }
    });
    return { ...result, recipient, phoneNumberId };
  };
  return sendTextMessage;
}
