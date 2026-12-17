import { createHmac, timingSafeEqual } from 'node:crypto';

const DECIMAL_DIGITS = Object.freeze(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);

function safeEqualText(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createWhatsAppWebhookHandlers({
  verifyToken = process.env.META_WHATSAPP_VERIFY_TOKEN,
  appSecret = process.env.META_APP_SECRET
} = {}) {
  return {
    verify(req, res) {
      const mode = req.query?.['hub.mode'];
      const token = req.query?.['hub.verify_token'];
      const challenge = req.query?.['hub.challenge'];

      if (!verifyToken) return res.status(503).type('text/plain').send('Webhook verification is not configured.');
      // Meta sends hub.challenge as a decimal string. Reject markup and unexpected
      // characters so request-controlled data cannot be reflected as active content.
      const validChallenge = typeof challenge === 'string' && /^[0-9]{1,512}$/.test(challenge);
      if (mode === 'subscribe' && safeEqualText(token, verifyToken) && validChallenge) {
        // Rebuild the response exclusively from fixed digit literals. This preserves
        // Meta's exact decimal challenge (including leading zeroes) without reflecting
        // the request string into the HTTP response.
        const safeChallenge = Array.from(challenge, digit => DECIMAL_DIGITS[digit.charCodeAt(0) - 48]).join('');
        return res.status(200).type('text/plain').send(safeChallenge);
      }
      return res.status(403).type('text/plain').send('Forbidden');
    },

    receive(req, res) {
      if (!appSecret) return res.status(503).json({ error: 'Webhook signature verification is not configured.' });
      const rawBody = req.rawBody;
      const signature = req.get('x-hub-signature-256');
      if (!Buffer.isBuffer(rawBody) || typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/i.test(signature)) {
        return res.status(401).json({ error: 'Invalid webhook signature.' });
      }
      const expected = 'sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex');
      if (!safeEqualText(signature.toLowerCase(), expected)) return res.status(401).json({ error: 'Invalid webhook signature.' });
      return res.status(200).json({ received: true });
    }
  };
}
