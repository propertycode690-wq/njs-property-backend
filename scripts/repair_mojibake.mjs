/**
 * One-off Mojibake Repair Script for UTF-8 strings previously decoded as Latin-1/Windows-1252.
 * Dry-run by default (prints counts without modifying DB). Pass --confirm to apply updates.
 *
 * Usage:
 *   node scripts/repair_mojibake.mjs
 *   node scripts/repair_mojibake.mjs --confirm
 */
import 'dotenv/config';
import { prisma } from '../src/config/db.js';

const MOJIBAKE_REPLACEMENTS = [
  ['â€”', '—'],
  ['â€“', '–'],
  ['â€™', '’'],
  ['â€˜', '‘'],
  ['â€œ', '“'],
  ['â€\u009d', '”'],
  ['â€¢', '•'],
  ['Â£', '£'],
  ['âš ï¸\u008f', '⚠️'],
  ['âš¡', '⚡'],
  ['Â ', ' '],
];

export function repairMojibakeString(str) {
  if (typeof str !== 'string' || !str) return str;
  let out = str;
  for (const [bad, good] of MOJIBAKE_REPLACEMENTS) {
    if (out.includes(bad)) {
      out = out.split(bad).join(good);
    }
  }
  return out;
}

const isConfirm = process.argv.includes('--confirm');

async function repairTable({ name, findAll, updateRow, fields }) {
  const rows = await findAll();
  let changed = 0;
  for (const row of rows) {
    const patch = {};
    let dirty = false;
    for (const f of fields) {
      if (typeof row[f] === 'string') {
        const fixed = repairMojibakeString(row[f]);
        if (fixed !== row[f]) {
          patch[f] = fixed;
          dirty = true;
        }
      }
    }
    if (dirty) {
      changed += 1;
      if (isConfirm) {
        await updateRow(row.id, patch);
      }
    }
  }
  return { table: name, scanned: rows.length, changed };
}

async function main() {
  const reports = [];
  reports.push(
    await repairTable({
      name: 'notifications',
      fields: ['title', 'desc', 'amount'],
      findAll: () => prisma.notification.findMany({ select: { id: true, title: true, desc: true, amount: true } }),
      updateRow: (id, data) => prisma.notification.update({ where: { id }, data }),
    })
  );
  reports.push(
    await repairTable({
      name: 'audit_logs',
      fields: ['details'],
      findAll: () => prisma.auditLog.findMany({ select: { id: true, details: true } }),
      updateRow: (id, data) => prisma.auditLog.update({ where: { id }, data }),
    })
  );
  reports.push(
    await repairTable({
      name: 'activity_events',
      fields: ['summary'],
      findAll: () => prisma.activityEvent.findMany({ select: { id: true, summary: true } }),
      updateRow: (id, data) => prisma.activityEvent.update({ where: { id }, data }),
    })
  );
  reports.push(
    await repairTable({
      name: 'email_templates',
      fields: ['name', 'subject', 'bodyHtml'],
      findAll: () => prisma.emailTemplate.findMany({ select: { id: true, name: true, subject: true, bodyHtml: true } }),
      updateRow: (id, data) => prisma.emailTemplate.update({ where: { id }, data }),
    })
  );

  console.log(JSON.stringify({ mode: isConfirm ? 'APPLIED' : 'DRY_RUN', reports }, null, 2));
}

if (process.argv[1] && process.argv[1].endsWith('repair_mojibake.mjs')) {
  main()
    .catch((err) => {
      console.error('Failed to repair mojibake:', err);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}
