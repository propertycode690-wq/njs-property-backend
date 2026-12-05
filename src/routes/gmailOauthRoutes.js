import crypto from 'crypto';
import { Router } from 'express';

const router = Router();

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getRedirectUri(req) {
  if (process.env.GMAIL_REDIRECT_URI) {
    return process.env.GMAIL_REDIRECT_URI.trim();
  }
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
    .split(',')[0]
    .trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:6000')
    .split(',')[0]
    .trim();
  return `${proto}://${host}/api/v1/gmail/callback`;
}

function signState(nonce) {
  const secret = process.env.JWT_SECRET || 'njs_oauth_state';
  const sig = crypto.createHmac('sha256', secret).update(nonce).digest('hex');
  return `${nonce}.${sig}`;
}

function verifyState(state) {
  if (!state || typeof state !== 'string' || !state.includes('.')) return false;
  const [nonce, sig] = state.split('.');
  if (!nonce || !sig) return false;
  const expected = signState(nonce).split('.')[1];
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

router.get('/connect', (req, res) => {
  const clientId = (process.env.GMAIL_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GMAIL_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) {
    return res
      .status(400)
      .send('<h3>GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET must be set in .env first.</h3>');
  }

  const redirectUri = getRedirectUri(req);
  const state = signState(crypto.randomBytes(16).toString('hex'));

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/gmail.send',
    access_type: 'offline',
    prompt: 'consent',
    state,
  });

  return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

router.get('/callback', async (req, res) => {
  const { code, error, state } = req.query || {};
  if (error) {
    return res
      .status(400)
      .send(`<h3>Google OAuth Error:</h3><pre>${escapeHtml(error)}</pre>`);
  }
  if (!verifyState(state)) {
    return res
      .status(400)
      .send('<h3>Invalid OAuth state. Please start again from /api/v1/gmail/connect.</h3>');
  }
  if (!code) {
    return res.status(400).send('<h3>Missing authorization code from Google.</h3>');
  }

  const clientId = (process.env.GMAIL_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GMAIL_CLIENT_SECRET || '').trim();
  const redirectUri = getRedirectUri(req);

  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(code),
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }).toString(),
    });
    const tokenJson = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenJson.refresh_token) {
      return res
        .status(400)
        .send(
          `<h3>Failed to obtain refresh token</h3><pre>${escapeHtml(
            JSON.stringify(tokenJson, null, 2)
          )}</pre><p>Make sure you clicked Allow with prompt=consent and this redirect URI is added in Google Cloud Console: <code>${escapeHtml(
            redirectUri
          )}</code></p>`
        );
    }

    const rt = escapeHtml(tokenJson.refresh_token);
    return res.status(200).send(`
      <!doctype html>
      <html>
        <head><meta charset="utf-8"><title>Gmail OAuth Connected</title></head>
        <body style="font-family:Arial,sans-serif;max-width:680px;margin:40px auto;padding:20px;line-height:1.6;">
          <h2 style="color:#166534;">Gmail OAuth Connected Successfully</h2>
          <p>Copy this <strong>GMAIL_REFRESH_TOKEN</strong> into your <code>.env</code> and Railway Variables, and set <code>EMAIL_PROVIDER=gmail_api</code>:</p>
          <textarea readonly onclick="this.select()" style="width:100%;height:90px;padding:10px;font-family:monospace;font-size:13px;">${rt}</textarea>
          <p style="color:#475569;font-size:13px;">Redirect URI used: <code>${escapeHtml(redirectUri)}</code></p>
        </body>
      </html>
    `);
  } catch (err) {
    return res
      .status(500)
      .send(`<h3>OAuth token exchange error:</h3><pre>${escapeHtml(err?.message || err)}</pre>`);
  }
});

export default router;
