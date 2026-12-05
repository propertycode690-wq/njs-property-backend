import 'dotenv/config';
import { prisma } from '../src/config/db.js';
import { importClientTermsTemplates } from '../src/services/termsImporterService.js';

async function main() {
  const result = await importClientTermsTemplates();
  console.log('Terms template import complete:');
  console.log(` - Imported (DRAFT): ${result.imported.length}`);
  for (const r of result.imported) {
    console.log(`   + ${r.templateId} v${r.versionNumber} (${r.status})`);
  }
  console.log(` - Unchanged (skipped): ${result.skipped.length}`);
  if (result.missing.length > 0) {
    console.warn(` - Missing source files: ${result.missing.map((m) => m.relPath).join(', ')}`);
  }
}

main()
  .catch((err) => {
    console.error('Failed to seed terms templates:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
