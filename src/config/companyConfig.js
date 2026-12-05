import { prisma } from './db.js';

/**
 * Single source of truth for NJS Property Group company details on the backend.
 * Reads from `system_settings` and environment variables; never fabricates RICS/VAT values.
 */
export const DEFAULT_COMPANY_CONFIG = {
  companyName: 'NJS Property Group',
  legalName: 'NJS Property Group Ltd',
  companyLegalName: 'NJS Property Group Ltd',
  companyNumber: '14367377',
  registeredOfficeAddress: 'The Belmont, Belmont Road, Uxbridge, UB8 1HE',
  tradingAddress: 'The Belmont, Belmont Road, Uxbridge, UB8 1HE',
  displayAddress: 'The Belmont, Belmont Road, Uxbridge, UB8 1HE',
  telephone: process.env.COMPANY_PHONE || '03333052777',
  telephoneDisplay: process.env.COMPANY_PHONE_DISPLAY || '0333 305 2777',
  phoneMain: process.env.COMPANY_PHONE_DISPLAY || '0333 305 2777',
  phoneMainTel: process.env.COMPANY_PHONE || '03333052777',
  phoneMobile: process.env.COMPANY_MOBILE || '07444 918809',
  email: process.env.COMPANY_EMAIL || 'info@njspropertygroup.com',
  emailInfo: process.env.COMPANY_EMAIL || 'info@njspropertygroup.com',
  openingHours: 'Monday-Friday 08:30-18:00, Saturday by appointment',
  // Unconfirmed: leave empty until confirmed by client
  ricsFirmNumber: process.env.RICS_FIRM_NUMBER || '',
  vatStatus: process.env.VAT_STATUS || '',
  vatNumber: process.env.VAT_NUMBER || '',
  vatRate: 0,
  vatConfirmed: false,
  vatLabel: 'VAT status not confirmed',
  trustpilotUrl: 'https://www.trustpilot.com/review/njspropertygroup.com',
};

const COMPANY_SETTING_KEYS = [
  'company_legal_name',
  'company_number',
  'registered_office_address',
  'trading_address',
  'phone_main',
  'phone_mobile',
  'email_info',
  'rics_firm_number',
  'vat_status',
  'vat_number',
  'opening_hours',
];

export function resolveVatMetadata(vatStatusRaw, vatNumberRaw = '') {
  const vatStatus = String(vatStatusRaw || '').trim().toUpperCase();
  const vatNumber = String(vatNumberRaw || '').trim();
  if (vatStatus === 'REGISTERED') {
    return {
      vatStatus: 'REGISTERED',
      vatNumber,
      vatRate: 20,
      vatConfirmed: true,
      vatLabel: 'inc. 20% UK VAT',
    };
  }
  if (vatStatus === 'NOT_REGISTERED') {
    return {
      vatStatus: 'NOT_REGISTERED',
      vatNumber: '',
      vatRate: 0,
      vatConfirmed: true,
      vatLabel: 'VAT not applicable',
    };
  }
  return {
    vatStatus: '',
    vatNumber,
    vatRate: 0,
    vatConfirmed: false,
    vatLabel: 'VAT status not confirmed',
  };
}

export async function getCompanyConfig() {
  try {
    const rows = await prisma.systemSetting.findMany({
      where: {
        key: { in: COMPANY_SETTING_KEYS },
      },
    });
    const map = {};
    for (const r of rows) {
      map[r.key] = r.value ?? '';
    }

    const companyLegalName =
      (map.company_legal_name || DEFAULT_COMPANY_CONFIG.companyLegalName).trim();
    const companyNumber = (map.company_number || DEFAULT_COMPANY_CONFIG.companyNumber).trim();
    const registeredOfficeAddress = (
      map.registered_office_address || DEFAULT_COMPANY_CONFIG.registeredOfficeAddress
    ).trim();
    const tradingAddress =
      map.trading_address !== undefined
        ? map.trading_address.trim()
        : DEFAULT_COMPANY_CONFIG.tradingAddress;
    const displayAddress = tradingAddress || registeredOfficeAddress;
    const phoneMain = (
      map.phone_main ||
      DEFAULT_COMPANY_CONFIG.phoneMain
    ).trim();
    const phoneMainTel = phoneMain.replace(/[^+\d]/g, '') || DEFAULT_COMPANY_CONFIG.phoneMainTel;
    const phoneMobile = (
      map.phone_mobile !== undefined ? map.phone_mobile : DEFAULT_COMPANY_CONFIG.phoneMobile
    ).trim();
    const emailInfo = (
      map.email_info ||
      DEFAULT_COMPANY_CONFIG.emailInfo
    ).trim();
    const openingHours = (map.opening_hours || DEFAULT_COMPANY_CONFIG.openingHours).trim();
    const ricsFirmNumber = (
      map.rics_firm_number !== undefined ? map.rics_firm_number : DEFAULT_COMPANY_CONFIG.ricsFirmNumber
    ).trim();
    const vatMeta = resolveVatMetadata(
      map.vat_status !== undefined ? map.vat_status : DEFAULT_COMPANY_CONFIG.vatStatus,
      map.vat_number !== undefined ? map.vat_number : DEFAULT_COMPANY_CONFIG.vatNumber
    );

    return {
      ...DEFAULT_COMPANY_CONFIG,
      companyName: companyLegalName.replace(/\s+Ltd$/i, '') || DEFAULT_COMPANY_CONFIG.companyName,
      legalName: companyLegalName,
      companyLegalName,
      companyNumber,
      registeredOfficeAddress,
      tradingAddress,
      displayAddress,
      phoneMain,
      phoneMainTel,
      telephone: phoneMainTel,
      telephoneDisplay: phoneMain,
      phoneMobile,
      email: emailInfo,
      emailInfo,
      openingHours,
      ricsFirmNumber,
      ...vatMeta,
      footerText: map.footer_text || '',
    };
  } catch {
    return DEFAULT_COMPANY_CONFIG;
  }
}
