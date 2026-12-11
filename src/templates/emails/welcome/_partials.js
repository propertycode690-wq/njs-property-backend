import { getLogoUrl, renderEmailLogoHtml } from '../../../utils/emailLogo.js';
import { getCompanyConfig } from '../../../config/companyConfig.js';

const escapeHtml = (v = '') =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export function renderWelcomeHeaderHtml(companyName = 'NJS Property Group', heading = 'WELCOME EMAIL') {
  return `
    <div style="padding: 20px 26px 14px; background: #ffffff; text-align: right;">
      <div style="display: inline-block; text-align: right;">
        ${renderEmailLogoHtml({ width: 190, height: 63, companyName })}
      </div>
    </div>
    <div style="background: linear-gradient(90deg, #0B1F4D 0%, #1E40AF 100%); padding: 12px 26px; border-bottom: 3px solid #2563EB;">
      <div style="color: #ffffff; font-size: 13px; font-weight: 800; letter-spacing: 0.6px; text-transform: uppercase;">
        ${escapeHtml(companyName)}${heading ? ` &mdash; ${escapeHtml(heading)}` : ''}
      </div>
      <div style="color: #bfdbfe; font-size: 11px; font-weight: 600; margin-top: 2px;">
        RICS Regulated Chartered Surveyors &bull; Independent Property Specialists
      </div>
    </div>
  `;
}

export function renderActivationBlockHtml({ isActive = false, activationUrl = '', portalDescriptionHtml = '', hideButton = false }) {
  if (isActive) {
    return `<p style="margin: 14px 0;">Your client portal account is already active — please log in to your secure client portal below.</p>`;
  }
  if (hideButton) {
    return portalDescriptionHtml || '';
  }
  const safeUrl = escapeHtml(activationUrl || '#');
  return `
    <div style="text-align: center; margin: 22px 0 16px;">
      <a href="${safeUrl}" style="background: #2563EB; color: #ffffff; padding: 13px 28px; border-radius: 8px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13.5px; letter-spacing: 0.4px; text-transform: uppercase;">Activate Customer Account</a>
    </div>
    ${portalDescriptionHtml}
  `;
}

export function renderLoginToBookButtonHtml(loginUrl = '', { isActive = false, activationUrl = '', showActivateBelow = false } = {}) {
  const safeUrl = escapeHtml(loginUrl || '#');
  const activateBtnHtml =
    showActivateBelow && !isActive
      ? `
    <div style="text-align: center; margin: 12px 0 24px;">
      <a href="${escapeHtml(activationUrl || '#')}" style="background: #0B1F4D; color: #ffffff; padding: 13px 28px; border-radius: 8px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13.5px; letter-spacing: 0.4px; text-transform: uppercase;">Activate Customer Account</a>
    </div>`
      : '';
  return `
    <div style="text-align: center; margin: 24px 0 ${activateBtnHtml ? '12px' : '24px'};">
      <a href="${safeUrl}" style="background: #0B1F4D; color: #ffffff; padding: 13px 30px; border-radius: 8px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 13.5px; letter-spacing: 0.4px; text-transform: uppercase;">Login to Book</a>
    </div>${activateBtnHtml}
  `;
}

export async function renderSignatureBlockHtml() {
  const company = await getCompanyConfig();
  const phoneDisplay = String(company.phoneMain || '').trim();
  const emailDisplay = String(company.emailInfo || '').trim();
  return `
    <div style="margin-top: 22px; font-size: 13.5px; line-height: 1.55; color: #1e293b;">
      <p style="margin: 0 0 10px; font-style: italic;">Kind Regards,</p>
      <p style="margin: 0; font-weight: 800; color: #0B1F4D;">NATASHA SHERGILL (AssocRICS, LLB Hons, MEWI, MCIOB, MRPSA)</p>
      <p style="margin: 2px 0; font-style: italic; color: #475569; font-weight: 600;">COMPANY DIRECTOR</p>
      <p style="margin: 2px 0; color: #334155;">NJS PROPERTY GROUP, ${escapeHtml(company.displayAddress || 'The Belmont, Belmont Road, Uxbridge, UB8 1HE')}</p>
      ${phoneDisplay ? `<p style="margin: 2px 0; color: #334155;">${escapeHtml(phoneDisplay)}</p>` : ''}
      ${emailDisplay ? `<p style="margin: 2px 0;"><a href="mailto:${escapeHtml(emailDisplay)}" style="color: #0B1F4D; text-decoration: none;">${escapeHtml(emailDisplay)}</a></p>` : ''}
    </div>
  `;
}

/**
 * Renders footer accreditation logos present in the repo (CIOB, RICS Regulated, RPSA, Expert Witness Institute).
 */
export function renderWelcomeFooterLogosHtml() {
  const logoUrl = getLogoUrl();
  if (!logoUrl) return '';
  let origin = '';
  try {
    origin = new URL(logoUrl).origin;
  } catch {
    return '';
  }

  const logos = [
    { file: 'ciob-logo.png', alt: 'CIOB — The Chartered Institute of Building', width: 120, height: 48 },
    { file: 'rics-regulated-logo.jpeg', alt: 'Regulated by RICS', width: 110, height: 52 },
    { file: 'rpsa-logo.png', alt: 'RPSA — Residential Property Surveyors Association', width: 120, height: 48 },
    { file: 'ewi-logo.jpg', alt: 'Expert Witness Institute — Full Member', width: 135, height: 42 },
  ];

  const cells = logos
    .map(
      (l) => `
        <td align="center" style="padding: 8px 12px; vertical-align: middle;">
          <img src="${escapeHtml(`${origin}/images/${l.file}`)}" alt="${escapeHtml(l.alt)}" width="${l.width}" height="${l.height}" style="width: ${l.width}px; height: ${l.height}px; object-fit: contain; display: block; border: 0;" />
        </td>`
    )
    .join('');

  return `
    <div style="margin-top: 20px; padding-top: 14px; border-top: 1px solid #e2e8f0; text-align: center;">
      <table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin: 0 auto; border-collapse: collapse;">
        <tr>${cells}</tr>
      </table>
    </div>
  `;
}
