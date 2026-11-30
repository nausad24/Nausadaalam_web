// Vercel Serverless Function: Delivers contact form messages via Resend, Web3Forms, or FormSubmit relay
const TARGET_EMAIL = process.env.CONTACT_TO_EMAIL || 'nausadalam9714@gmail.com';
const SITE_ORIGIN = process.env.SITE_ORIGIN || 'https://nausadaalam.com.np';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'OPTIONS,POST');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version'
  );
}

async function fetchWithTimeout(url, options, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function sendViaResend({ name, email, subject, message }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return null;

  const fromAddress = process.env.RESEND_FROM_EMAIL || 'Nausad Aalam Portfolio <onboarding@resend.dev>';
  const textBody = [
    'New message from Nausad Aalam Portfolio',
    `Name: ${name}`,
    `Email: ${email}`,
    `Subject: ${subject}`,
    '',
    'Message:',
    message
  ].join('\n');

  const response = await fetchWithTimeout('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: fromAddress,
      to: [TARGET_EMAIL],
      reply_to: email,
      subject: `[Portfolio] ${subject} — ${name}`,
      text: textBody
    })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || `Resend failed with HTTP ${response.status}`);
  }
  return { ok: true, provider: 'resend', id: data.id || null };
}

async function sendViaWeb3Forms({ name, email, subject, message }) {
  const accessKey = process.env.WEB3FORMS_ACCESS_KEY;
  if (!accessKey) return null;

  const response = await fetchWithTimeout('https://api.web3forms.com/submit', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      access_key: accessKey,
      subject: `[Portfolio] ${subject} — ${name}`,
      from_name: 'Nausad Aalam Portfolio',
      name,
      email,
      replyto: email,
      message
    })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) {
    throw new Error(data.message || `Web3Forms failed with HTTP ${response.status}`);
  }
  return { ok: true, provider: 'web3forms' };
}

async function sendViaFormSubmit({ name, email, subject, message }) {
  const response = await fetchWithTimeout(`https://formsubmit.co/ajax/${encodeURIComponent(TARGET_EMAIL)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: SITE_ORIGIN,
      Referer: `${SITE_ORIGIN}/`
    },
    body: JSON.stringify({
      name,
      email,
      _subject: subject,
      _replyto: email,
      _captcha: 'false',
      _template: 'table',
      message
    })
  });

  const rawText = await response.text();
  let data = {};
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    throw new Error(`FormSubmit returned non-JSON response (HTTP ${response.status})`);
  }

  const isSuccess = response.ok && (data.success === 'true' || data.success === true);
  const respMsg = String(data.message || '').toLowerCase();
  const needsActivation = respMsg.includes('activation') || respMsg.includes('actived') || respMsg.includes('activate');

  if (isSuccess) {
    return { ok: true, provider: 'formsubmit' };
  }
  if (needsActivation) {
    return { ok: false, needsActivation: true, provider: 'formsubmit', message: data.message };
  }
  throw new Error(data.message || `FormSubmit failed with HTTP ${response.status}`);
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ ok: false, error: 'Invalid JSON body' });
    }
  }

  const name = String(body?.name || '').trim();
  const email = String(body?.email || '').trim();
  const subject = String(body?.subject || '').trim();
  const message = String(body?.message || '').trim();

  if (!name || !email || !subject || !message) {
    return res.status(400).json({ ok: false, error: 'All fields (name, email, subject, message) are required.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ ok: false, error: 'Please provide a valid email address.' });
  }
  if (name.length > 150 || subject.length > 250 || message.length > 5000) {
    return res.status(400).json({ ok: false, error: 'Input exceeds maximum allowed length.' });
  }

  const hasDedicatedProvider = Boolean(process.env.RESEND_API_KEY || process.env.WEB3FORMS_ACCESS_KEY);

  try {
    const resendResult = await sendViaResend({ name, email, subject, message });
    if (resendResult) return res.status(200).json(resendResult);

    const web3Result = await sendViaWeb3Forms({ name, email, subject, message });
    if (web3Result) return res.status(200).json(web3Result);

    const formSubmitResult = await sendViaFormSubmit({ name, email, subject, message });
    if (formSubmitResult.needsActivation) {
      return res.status(202).json(formSubmitResult);
    }
    return res.status(200).json(formSubmitResult);
  } catch (err) {
    const statusCode = hasDedicatedProvider ? 502 : 503;
    return res.status(statusCode).json({
      ok: false,
      configured: hasDedicatedProvider,
      error: err?.name === 'AbortError' ? 'Upstream mail relay timed out' : (err?.message || 'Mail delivery failed')
    });
  }
};
