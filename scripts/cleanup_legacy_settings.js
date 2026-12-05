import 'dotenv/config';
import { prisma } from '../src/config/db.js';

const FAKE_PATTERNS = [/084920/i, /7946/i, /0800\s*169/i, /berkeley/i, /GB\s*984\s*2190\s*44/i];

const LEGACY_TO_NEW = [
  ['practice_name', 'company_legal_name'],
  ['operations_email', 'email_info'],
  ['email_from', 'email_info'],
  ['operations_phone', 'phone_main'],
  ['company_phone', 'phone_main'],
  ['vat_registration_number', 'vat_number'],
];

const LEGACY_KEYS_TO_DELETE = [
  'practice_name',
  'operations_email',
  'operations_phone',
  'email_from',
  'company_phone',
  'vat_registration_number',
  'footer_text',
];

export const isFakeSettingValue = (val) => {
  const s = String(val || '').trim();
  if (!s) return false;
  return FAKE_PATTERNS.some((rx) => rx.test(s));
};

export async function cleanupLegacySettings({ apply = false } = {}) {
  const rows = await prisma.systemSetting.findMany();
  const byKey = new Map(rows.map((r) => [r.key, r]));

  const migrations = [];
  const deletions = [];

  for (const [oldKey, newKey] of LEGACY_TO_NEW) {
    const oldRow = byKey.get(oldKey);
    if (!oldRow) continue;
    const oldVal = String(oldRow.value || '').trim();
    if (!oldVal || isFakeSettingValue(oldVal)) continue;

    const existingNew = byKey.get(newKey);
    const newVal = String(existingNew?.value || '').trim();
    if (!newVal) {
      migrations.push({ from: oldKey, to: newKey, value: oldVal, category: oldRow.category || 'COMPANY' });
      if (apply) {
        await prisma.systemSetting.upsert({
          where: { key: newKey },
          update: { value: oldVal },
          create: { key: newKey, value: oldVal, category: oldRow.category || 'COMPANY' },
        });
      }
      byKey.set(newKey, { key: newKey, value: oldVal });
    }
  }

  for (const row of rows) {
    const isLegacyKey = LEGACY_KEYS_TO_DELETE.includes(row.key);
    const hasFakeVal = isFakeSettingValue(row.value);
    if (isLegacyKey || hasFakeVal) {
      deletions.push({
        key: row.key,
        reason: isLegacyKey && hasFakeVal ? 'legacy_key+fake_value' : isLegacyKey ? 'legacy_key' : 'fake_value',
        valuePreview: String(row.value || '').slice(0, 80),
      });
      if (apply) {
        await prisma.systemSetting.delete({ where: { key: row.key } }).catch(() => {});
      }
    }
  }

  return { apply, migrations, deletions };
}

const isMain = process.argv[1] && process.argv[1].endsWith('cleanup_legacy_settings.js');
if (isMain) {
  const apply = process.argv.includes('--apply');
  cleanupLegacySettings({ apply })
    .then((res) => {
      console.log(`[cleanup_legacy_settings] Mode: ${res.apply ? 'APPLY' : 'DRY-RUN'}`);
      console.log(`  Migrations (${res.migrations.length}):`, res.migrations);
      console.log(`  Deletions (${res.deletions.length}):`, res.deletions);
    })
    .catch((err) => {
      console.error('[cleanup_legacy_settings] Error:', err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
