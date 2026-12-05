import '../src/config/env.js';
import { prisma } from '../src/config/db.js';

/**
 * Updates `system_settings` from environment variables (COMPANY_*, BANK_*, RICS_FIRM_NUMBER, VAT_NUMBER)
 * without hardcoding unverified values.
 */
async function main() {
  const candidates = {
    practice_name: process.env.COMPANY_NAME,
    operations_email: process.env.COMPANY_EMAIL || process.env.ENQUIRY_NOTIFICATION_EMAIL,
    company_phone: process.env.COMPANY_PHONE_DISPLAY || process.env.COMPANY_PHONE,
    company_address: process.env.COMPANY_ADDRESS,
    rics_firm_number: process.env.RICS_FIRM_NUMBER,
    vat_number: process.env.VAT_NUMBER,
    bank_account_name: process.env.BANK_ACCOUNT_NAME,
    bank_sort_code: process.env.BANK_SORT_CODE,
    bank_account_number: process.env.BANK_ACCOUNT_NUMBER,
  };

  let updated = 0;
  for (const [key, value] of Object.entries(candidates)) {
    if (value && String(value).trim()) {
      await prisma.systemSetting.upsert({
        where: { key },
        update: { value: String(value).trim(), category: 'company' },
        create: { key, value: String(value).trim(), category: 'company' },
      });
      updated += 1;
      console.log(`Updated system_settings[${key}]`);
    }
  }
  console.log(`Finished. ${updated} setting(s) updated.`);
}

main()
  .catch((err) => {
    console.error('[FATAL]', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
