const path = require('path');
const express = require('express');
const cors = require('cors');
const qrcode = require('qrcode-terminal');
const QRCode = require('qrcode-terminal/vendor/QRCode');
const QRErrorCorrectLevel = require('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel');
const { Client, LocalAuth } = require('whatsapp-web.js');

const PORT = Number(process.env.WHATSAPP_SERVICE_PORT || process.env.PORT || 3001);
const BRAND_NAME = process.env.WHATSAPP_BRAND_NAME || 'MAXMARKET';
const AUTH_DATA_PATH = process.env.WHATSAPP_AUTH_PATH || path.join(__dirname, '.wwebjs_auth');

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

let isReady = false;
let clientState = 'INITIALIZING';
let lastError = null;
let connectedPhone = null;
let latestQr = null;

function renderQrSvg(qrText) {
  if (!qrText) return '';
  const qr = new QRCode(-1, QRErrorCorrectLevel.L);
  qr.addData(qrText);
  qr.make();
  const count = qr.getModuleCount();
  const pad = 4;
  const size = count + pad * 2;
  const rects = [];
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) {
        rects.push(`<rect x="${c + pad}" y="${r + pad}" width="1" height="1" fill="#0f172a"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="260" height="260" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#ffffff"/>${rects.join('')}</svg>`;
}

function formatPhoneDigits(rawPhone) {
  if (!rawPhone) return null;
  let digits = String(rawPhone).replace(/\D/g, '');
  if (!digits) return null;
  // Default 10-digit Indian mobile numbers to country code 91
  if (digits.length === 10) {
    digits = '91' + digits;
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = '91' + digits.slice(1);
  }
  if (digits.length < 10 || digits.length > 15) {
    return null;
  }
  return digits;
}

function buildOrderMessage(payload = {}) {
  const brand = payload.brandName || BRAND_NAME;
  const customerName = payload.customerName || 'Valued Customer';
  const orderId = payload.orderId || 'N/A';
  const vendorName = payload.vendorName || 'MAXMARKET Partner Shop';
  const paymentMethod = payload.paymentMethod || 'Cash on Delivery (COD)';
  const totalAmount = Number(payload.totalAmount || 0).toFixed(2);
  const statusLabel = payload.statusLabel || payload.orderStatus || 'Order Confirmed';
  const items = Array.isArray(payload.items) ? payload.items : [];
  const itemLines = items.length
    ? items.map(i => `• ${i.name} × ${i.quantity || 1} — ₹${Number(i.subtotal ?? (i.price || 0) * (i.quantity || 1)).toFixed(2)}`).join('\n')
    : '• Marketplace order items';

  return [
    `*${brand}* — Order Update`,
    `Hello ${customerName},`,
    '',
    `*Status:* ${statusLabel}`,
    `*Order ID:* ${orderId}`,
    `*Shop / Vendor:* ${vendorName}`,
    '',
    '*Ordered Products:*',
    itemLines,
    '',
    `*Total Amount:* ₹${totalAmount}`,
    `*Payment Method:* ${paymentMethod}`,
    payload.note ? `\n${payload.note}` : '',
    '',
    `Thank you for shopping local with *${brand}*!`
  ].filter(line => line !== null && line !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const puppeteerArgs = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-accelerated-2d-canvas',
  '--no-first-run',
  '--no-zygote',
  '--disable-gpu'
];

const client = new Client({
  authStrategy: new LocalAuth({
    clientId: 'maxmarket-whatsapp',
    dataPath: AUTH_DATA_PATH
  }),
  puppeteer: {
    headless: true,
    args: puppeteerArgs
  }
});

client.on('qr', qr => {
  clientState = 'QR_REQUIRED';
  isReady = false;
  latestQr = qr;
  console.log('\n=====================================================');
  console.log(`  [${BRAND_NAME} WhatsApp Service] Scan QR Code at http://localhost:${PORT}/`);
  console.log('  Or scan below: WhatsApp -> Linked Devices -> Link a Device');
  console.log('=====================================================');
  qrcode.generate(qr, { small: true });
});

client.on('authenticated', () => {
  clientState = 'AUTHENTICATED';
  lastError = null;
  latestQr = null;
  console.log(`[${BRAND_NAME} WhatsApp] Session authenticated.`);
});

client.on('auth_failure', msg => {
  clientState = 'AUTH_FAILURE';
  isReady = false;
  lastError = msg || 'Authentication failed';
  console.error(`[${BRAND_NAME} WhatsApp] Auth failure:`, lastError);
});

client.on('ready', () => {
  isReady = true;
  clientState = 'READY';
  lastError = null;
  latestQr = null;
  connectedPhone = client.info?.wid?.user || null;
  console.log(`[${BRAND_NAME} WhatsApp] Client READY! Connected as +${connectedPhone || 'unknown'}`);
});

client.on('disconnected', reason => {
  isReady = false;
  clientState = 'DISCONNECTED';
  lastError = reason || 'Disconnected';
  console.warn(`[${BRAND_NAME} WhatsApp] Client disconnected:`, lastError);
});

async function sendWhatsAppText(rawPhone, messageText) {
  if (!isReady) {
    const err = new Error(`WhatsApp client is not ready (current state: ${clientState}). Scan the QR code in the WhatsApp service terminal first.`);
    err.statusCode = 503;
    throw err;
  }

  const digits = formatPhoneDigits(rawPhone);
  if (!digits) {
    const err = new Error('Invalid phone number provided for WhatsApp delivery.');
    err.statusCode = 400;
    throw err;
  }

  let chatId = `${digits}@c.us`;
  try {
    const numberId = await client.getNumberId(digits);
    if (!numberId) {
      const err = new Error(`Phone number +${digits} is not registered on WhatsApp.`);
      err.statusCode = 404;
      throw err;
    }
    chatId = numberId._serialized || chatId;
  } catch (lookupErr) {
    if (lookupErr.statusCode === 404) throw lookupErr;
    // If getNumberId fails transiently, attempt direct chatId send
  }

  const sent = await client.sendMessage(chatId, messageText);
  return {
    ok: true,
    to: `+${digits}`,
    chatId,
    messageId: sent?.id?._serialized || null
  };
}

app.get('/', (_req, res) => {
  const qrSvg = !isReady && latestQr ? renderQrSvg(latestQr) : '';
  res.type('html').send(`<!doctype html>
<html><head><meta charset="utf-8"><title>${BRAND_NAME} WhatsApp Link</title>
<meta http-equiv="refresh" content="${isReady ? '15' : '3'}">
<style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;display:grid;place-items:center;min-height:100vh;margin:0}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;max-width:420px;text-align:center;box-shadow:0 8px 24px rgba(15,23,42,.08)}
.pill{display:inline-block;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:700;margin-bottom:12px;background:${isReady ? '#dcfce7' : '#fef3c7'};color:${isReady ? '#166534' : '#92400e'}}
.qr{background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:12px;display:inline-block;margin:12px 0}</style></head>
<body><div class="card">
  <div class="pill">${isReady ? '✅ CONNECTED & READY' : clientState}</div>
  <h2 style="margin:0 0 8px;">${BRAND_NAME} WhatsApp Service</h2>
  ${isReady
    ? `<p>Connected as <b>+${connectedPhone || 'WhatsApp'}</b>.<br>Customer order notifications are now active!</p>`
    : (qrSvg
      ? `<p style="font-size:13px;color:#475569;">Open <b>WhatsApp → Linked Devices → Link a Device</b> on your phone and scan this QR code:</p><div class="qr">${qrSvg}</div><p style="font-size:11px;color:#64748b;">Auto-refreshes every 3 seconds…</p>`
      : `<p style="font-size:13px;color:#475569;">Starting WhatsApp Web… please wait a few seconds (auto-refreshing).</p>`)}
</div></body></html>`);
});

app.get(['/health', '/status'], (_req, res) => {
  res.json({
    status: isReady ? 'ready' : 'pending',
    service: `${BRAND_NAME} WhatsApp Service`,
    ready: isReady,
    state: clientState,
    connectedPhone: connectedPhone ? `+${connectedPhone}` : null,
    lastError
  });
});

app.post('/send-message', async (req, res) => {
  const { phone, message, orderId, eventType } = req.body || {};
  if (!phone || !message || !String(message).trim()) {
    return res.status(400).json({ ok: false, error: 'Both phone and message are required.' });
  }
  try {
    const result = await sendWhatsAppText(phone, String(message).trim());
    console.log(`[${BRAND_NAME} WhatsApp] Sent ${eventType || 'message'} (${orderId || '-'}) to ${result.to}`);
    return res.json(result);
  } catch (err) {
    const code = err.statusCode || 500;
    console.warn(`[${BRAND_NAME} WhatsApp] Send failed (${orderId || '-'}) -> ${err.message}`);
    return res.status(code).json({ ok: false, error: err.message });
  }
});

app.post('/send-order-notification', async (req, res) => {
  const body = req.body || {};
  if (!body.phone) {
    return res.status(400).json({ ok: false, error: 'Customer phone is required.' });
  }
  const messageText = body.message || buildOrderMessage(body);
  try {
    const result = await sendWhatsAppText(body.phone, messageText);
    console.log(`[${BRAND_NAME} WhatsApp] Order notification sent (${body.orderId || '-'}) to ${result.to}`);
    return res.json({ ...result, preview: messageText });
  } catch (err) {
    const code = err.statusCode || 500;
    console.warn(`[${BRAND_NAME} WhatsApp] Order notification failed (${body.orderId || '-'}) -> ${err.message}`);
    return res.status(code).json({ ok: false, error: err.message });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log('=====================================================');
  console.log(`  ${BRAND_NAME} WhatsApp Service listening on http://localhost:${PORT}`);
  console.log('  Health check: http://localhost:' + PORT + '/health');
  console.log('=====================================================');
  client.initialize().catch(err => {
    clientState = 'INIT_ERROR';
    lastError = err.message;
    console.error(`[${BRAND_NAME} WhatsApp] Initialization error:`, err);
  });
});
