import { env } from '../config/env.js';
import { logger } from './logger.js';

const LOGO_PATH = '/images/njs-official-logo.png';

const escapeHtml = (value = '') =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function isPrivateOrLocalHostname(hostname = '') {
  const host = String(hostname).trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0') {
    return true;
  }
  if (host.endsWith('.local') || host.endsWith('.localhost')) {
    return true;
  }
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host) || /^127\./.test(host)) {
    return true;
  }
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172) {
    const second = parseInt(m172[1], 10);
    if (second >= 16 && second <= 31) return true;
  }
  if (/^(fc|fd|fe80)/i.test(host)) {
    return true;
  }
  return false;
}

/**
 * Returns the public email logo URL from NJS_LOGO_URL or FRONTEND_URL + /images/njs-official-logo.png.
 * In production, enforces public HTTPS and rejects localhost/127.0.0.1/private IPs,
 * logging an error and returning null so callers fall back to a styled text header.
 */
export function getLogoUrl() {
  const explicit = String(process.env.NJS_LOGO_URL || '').trim();
  const frontendUrlRaw = String(process.env.FRONTEND_URL || '').trim();
  const clientUrlRaw = String(process.env.CLIENT_URL || env.CLIENT_URL || '').trim();

  let baseUrl = '';
  if (frontendUrlRaw) {
    baseUrl = frontendUrlRaw.split(',')[0].trim().replace(/\/+$/, '');
  } else if (clientUrlRaw) {
    const candidates = clientUrlRaw
      .split(',')
      .map((u) => u.trim().replace(/\/+$/, ''))
      .filter(Boolean);
    const publicHttps = candidates.find((u) => {
      try {
        const p = new URL(u);
        return p.protocol === 'https:' && !isPrivateOrLocalHostname(p.hostname);
      } catch {
        return false;
      }
    });
    if (publicHttps) {
      baseUrl = publicHttps;
    } else if (process.env.NODE_ENV === 'development') {
      // Localhost URLs cannot be fetched by Gmail/Outlook image proxies when testing emails locally
      baseUrl = 'https://njspropertygroup.com';
    } else {
      baseUrl = candidates[0] || '';
    }
  }

  if (!baseUrl) {
    baseUrl = process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'development'
      ? 'https://njspropertygroup.com'
      : 'http://localhost:5173';
  }
  const candidate = explicit || `${baseUrl}${LOGO_PATH}`;

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    logger.error(`[emailLogo] Invalid logo URL "${candidate}". Falling back to text header.`);
    return null;
  }

  const isProd = process.env.NODE_ENV === 'production';
  if (isProd) {
    if (parsed.protocol !== 'https:') {
      logger.error(`[emailLogo] Production logo URL must use HTTPS (got "${candidate}"). Falling back to text header.`);
      return null;
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      logger.error(`[emailLogo] Production logo URL cannot target localhost or private IP ("${candidate}"). Falling back to text header.`);
      return null;
    }
  } else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    logger.error(`[emailLogo] Unsupported logo URL protocol "${parsed.protocol}". Falling back to text header.`);
    return null;
  }

  return parsed.toString();
}

/**
 * Renders either an explicit-dimension <img> tag for the verified logo URL
 * or a clean styled text header if no valid public logo URL is available.
 */
export function renderEmailLogoHtml({
  width = 220,
  height = 73,
  companyName = 'NJS Property Group',
} = {}) {
  const url = getLogoUrl();
  if (!url) {
    return `<div style="font-family: 'Plus Jakarta Sans', Arial, sans-serif; font-size: 18px; font-weight: 800; color: #0B1F4D; letter-spacing: 0.4px; line-height: 1.2;">${escapeHtml(String(companyName).toUpperCase())}</div>`;
  }
  return `<img src="${escapeHtml(url)}" alt="${escapeHtml(companyName)}" width="${width}" height="${height}" style="width: ${width}px; max-width: 100%; height: auto; display: block; border: 0; font-family: Arial, sans-serif; font-size: 16px; font-weight: 800; color: #0B1F4D;" />`;
}

/**
 * Renders the 4 official accreditation badges (Regulated by RICS, RICS Registered Valuer, CIOB, RPSA)
 * using the same verified public HTTPS origin as getLogoUrl().
 */
export function renderAccreditationBadgesHtml() {
  const logoUrl = getLogoUrl();
  if (!logoUrl) return '';
  let origin = '';
  try {
    origin = new URL(logoUrl).origin;
  } catch {
    return '';
  }
  const badges = [
    { file: 'rics-regulated-logo.jpeg', alt: 'Regulated by RICS', width: 92 },
    { file: 'rics-valuer-logo.png', alt: 'RICS Registered Valuer', width: 92 },
    { file: 'ciob-logo.png', alt: 'CIOB Chartered Institute of Building', width: 92 },
    { file: 'rpsa-logo.png', alt: 'RPSA Residential Property Surveyors Association', width: 92 },
  ];
  const cells = badges
    .map(
      (b) => `
        <td align="center" style="padding: 6px 8px; vertical-align: middle;">
          <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 6px 8px; display: inline-block;">
            <img src="${escapeHtml(`${origin}/images/${b.file}`)}" alt="${escapeHtml(b.alt)}" width="${b.width}" style="width: ${b.width}px; max-width: 100%; height: auto; display: block; border: 0;" />
          </div>
        </td>`
    )
    .join('');

  return `
    <div style="background: #f8fafc; padding: 14px 20px; border-top: 1px solid #e2e8f0; text-align: center;">
      <div style="font-size: 10.5px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.6px; margin-bottom: 8px;">
        Professional Accreditations &amp; Regulation
      </div>
      <table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin: 0 auto; border-collapse: collapse;">
        <tr>${cells}</tr>
      </table>
    </div>
  `;
}

let cachedLogoCheck = null;

/**
 * Sends a HEAD request to getLogoUrl() to verify HTTP 200 and image content-type.
 */
export async function checkLogoReachability() {
  const url = getLogoUrl();
  const checkedAt = new Date().toISOString();
  if (!url) {
    cachedLogoCheck = {
      reachable: false,
      url: null,
      status: null,
      contentType: null,
      checkedAt,
      error: 'Logo URL invalid or disallowed in production',
    };
    return cachedLogoCheck;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, { method: 'HEAD', signal: controller.signal });
    const contentType = res.headers.get('content-type') || '';
    const isImage = contentType.toLowerCase().startsWith('image/');
    const reachable = res.status === 200 && (isImage || !contentType);
    if (!reachable) {
      logger.warn(`[emailLogo] Logo HEAD check failed for ${url}: HTTP ${res.status} (content-type: ${contentType || 'none'})`);
    }
    cachedLogoCheck = {
      reachable,
      url,
      status: res.status,
      contentType: contentType || null,
      checkedAt,
      error: reachable ? null : `HTTP ${res.status}`,
    };
  } catch (err) {
    logger.warn(`[emailLogo] Logo HEAD check error for ${url}: ${err.message}`);
    cachedLogoCheck = {
      reachable: false,
      url,
      status: null,
      contentType: null,
      checkedAt,
      error: err.message,
    };
  } finally {
    clearTimeout(timer);
  }
  return cachedLogoCheck;
}

export async function getLogoReachabilityStatus() {
  if (!cachedLogoCheck || cachedLogoCheck.url !== getLogoUrl()) {
    return checkLogoReachability();
  }
  return cachedLogoCheck;
}
