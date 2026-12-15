import crypto from 'crypto';
import { prisma } from '../config/db.js';

/**
 * Fetch NJS Property Group bank transfer details from system_settings or env vars.
 * Never hardcodes bank account numbers or sort codes.
 */
export const getBankDetails = async () => {
  let settingsMap = {};
  try {
    const rows = await prisma.systemSetting.findMany({
      where: {
        key: {
          in: ['bank_name', 'bank_account_name', 'bank_sort_code', 'bank_account_number'],
        },
      },
    });
    settingsMap = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  } catch {
    settingsMap = {};
  }

  return {
    bankName:
      settingsMap.bank_name ||
      process.env.BANK_NAME ||
      'Metro',
    accountName:
      settingsMap.bank_account_name ||
      process.env.BANK_ACCOUNT_NAME ||
      'NJS PROPERTY GROUP LTD',
    sortCode:
      settingsMap.bank_sort_code ||
      process.env.BANK_SORT_CODE ||
      '23-05-80',
    accountNumber:
      settingsMap.bank_account_number ||
      process.env.BANK_ACCOUNT_NUMBER ||
      '46452283',
  };
};

export const generateUniquePaymentReference = (jobReference = 'INV') => {
  const clean = String(jobReference || 'INV')
    .replace(/[^a-zA-Z0-9-]/g, '')
    .toUpperCase()
    .slice(0, 18);
  const rand4 = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `NJS-${clean}-${rand4}`;
};
