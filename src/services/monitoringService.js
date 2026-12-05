import { logger } from '../utils/logger.js';
import { sendViaProvider } from './emailProvider.js';
import { env } from '../config/env.js';

const WINDOW_MS = 5 * 60 * 1000;
const COOLDOWN_MS = 15 * 60 * 1000;
const FIVE_XX_THRESHOLD = 5;

let recent5xxTimestamps = [];
let lastAlertSentAt = 0;

export function resetMonitoringState() {
  recent5xxTimestamps = [];
  lastAlertSentAt = 0;
}

export async function record5xxError({ method, path, message, stack }) {
  const now = Date.now();
  const payload = {
    level: 'error',
    event: 'HTTP_5XX',
    timestamp: new Date(now).toISOString(),
    method,
    path,
    message,
  };
  logger.error(JSON.stringify(payload));

  // Optional external error-tracking hook (disabled unless explicitly enabled by client)
  if (process.env.ENABLE_ERROR_TRACKING === 'true' && process.env.ERROR_TRACKING_DSN) {
    logger.info(`[Monitoring] External error-tracking hook active (${method} ${path})`);
  }

  recent5xxTimestamps = recent5xxTimestamps.filter((ts) => now - ts <= WINDOW_MS);
  recent5xxTimestamps.push(now);

  if (recent5xxTimestamps.length >= FIVE_XX_THRESHOLD && now - lastAlertSentAt >= COOLDOWN_MS) {
    lastAlertSentAt = now;
    await sendOwnerMonitoringAlert({
      subject: `[ALERT] Repeated 5xx Errors on NJS Platform (${recent5xxTimestamps.length} in 5m)`,
      text: `Detected ${recent5xxTimestamps.length} HTTP 5xx errors in the last 5 minutes.\nLatest: ${method} ${path} — ${message}\n${process.env.NODE_ENV !== 'production' && stack ? stack : ''}`,
    });
    return { alerted: true, count: recent5xxTimestamps.length };
  }

  return { alerted: false, count: recent5xxTimestamps.length };
}

export async function alertWebhookOrEmailFailure({ source, detail }) {
  const payload = {
    level: 'error',
    event: 'PIPELINE_FAILURE',
    timestamp: new Date().toISOString(),
    source,
    detail,
  };
  logger.error(JSON.stringify(payload));

  const now = Date.now();
  if (now - lastAlertSentAt >= COOLDOWN_MS) {
    lastAlertSentAt = now;
    await sendOwnerMonitoringAlert({
      subject: `[ALERT] ${source} Processing Failure — NJS Platform`,
      text: `Failure detected in ${source}:\n${detail}`,
    });
    return { alerted: true };
  }
  return { alerted: false };
}

async function sendOwnerMonitoringAlert({ subject, text }) {
  const alertEmail =
    process.env.ALERT_EMAIL ||
    process.env.ENQUIRY_NOTIFICATION_EMAIL ||
    env.ENQUIRY_NOTIFICATION_EMAIL ||
    'info@njspropertygroup.com';

  try {
    await sendViaProvider({
      to: alertEmail,
      subject,
      html: `<pre style="font-family:monospace;font-size:13px;">${text.replace(/[<>&]/g, '')}</pre>`,
    });
  } catch (err) {
    logger.error(`[Monitoring] Failed to send owner alert email: ${err.message}`);
  }
}
