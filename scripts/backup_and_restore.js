import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';
import { prisma } from '../src/config/db.js';
import { STORAGE_ROOT } from '../src/utils/fileStorage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKUPS_DIR = path.resolve(__dirname, '../backups');
const RETENTION_DAYS = parseInt(process.env.BACKUP_RETENTION_DAYS || '14', 10);

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return 0;
  ensureDir(dest);
  let count = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      count += copyDirRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
      count += 1;
    }
  }
  return count;
}

export async function runBackup() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const targetDir = path.join(BACKUPS_DIR, stamp);
  ensureDir(targetDir);

  let dbMethod = 'prisma-json';
  const sqlPath = path.join(targetDir, 'database.sql');
  const dbUrl = process.env.DATABASE_URL || '';

  // Attempt native mysqldump if available on PATH and DATABASE_URL is MySQL
  if (dbUrl.startsWith('mysql://')) {
    try {
      const parsed = new URL(dbUrl);
      const user = decodeURIComponent(parsed.username || 'root');
      const pass = decodeURIComponent(parsed.password || '');
      const host = parsed.hostname || '127.0.0.1';
      const port = parsed.port || '3306';
      const dbName = parsed.pathname.replace(/^\//, '');
      const passArg = pass ? `-p"${pass}"` : '';
      execSync(
        `mysqldump -h ${host} -P ${port} -u "${user}" ${passArg} --single-transaction --routines --triggers "${dbName}" > "${sqlPath}"`,
        { stdio: 'pipe', shell: true }
      );
      dbMethod = 'mysqldump';
    } catch {
      // Fallback to Prisma JSON snapshot if mysqldump binary is absent
    }
  }

  if (dbMethod === 'prisma-json') {
    const [users, leads, jobs, quotes, terms, invoices, settings] = await Promise.all([
      prisma.user.findMany(),
      prisma.lead.findMany(),
      prisma.job.findMany(),
      prisma.quote.findMany(),
      prisma.term.findMany(),
      prisma.invoice.findMany(),
      prisma.systemSetting.findMany(),
    ]);
    fs.writeFileSync(
      path.join(targetDir, 'database.snapshot.json'),
      JSON.stringify({ users, leads, jobs, quotes, terms, invoices, settings }, null, 2)
    );
  }

  const uploadsCount = copyDirRecursive(STORAGE_ROOT, path.join(targetDir, 'storage'));
  const manifest = {
    createdAt: new Date().toISOString(),
    dbMethod,
    uploadsCount,
    retentionDays: RETENTION_DAYS,
  };
  fs.writeFileSync(path.join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  // Prune backups older than RETENTION_DAYS
  const cutoffMs = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let pruned = 0;
  for (const name of fs.readdirSync(BACKUPS_DIR)) {
    const full = path.join(BACKUPS_DIR, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory() && stat.mtimeMs < cutoffMs) {
      fs.rmSync(full, { recursive: true, force: true });
      pruned += 1;
    }
  }

  return { targetDir, ...manifest, pruned };
}

export function verifyBackup(dir) {
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing manifest.json in ${dir}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const hasSql = fs.existsSync(path.join(dir, 'database.sql'));
  const hasJson = fs.existsSync(path.join(dir, 'database.snapshot.json'));
  if (!hasSql && !hasJson) {
    throw new Error(`No database dump or snapshot found in ${dir}`);
  }
  return { valid: true, manifest, hasSql, hasJson };
}

const args = process.argv.slice(2);
if (args.includes('--backup')) {
  runBackup()
    .then((res) => {
      console.log('[Backup Complete]', JSON.stringify(res, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('[Backup Failed]', err);
      process.exit(1);
    });
} else if (args.includes('--verify')) {
  const dir = args[args.indexOf('--verify') + 1];
  if (!dir) {
    console.error('Usage: node scripts/backup_and_restore.js --verify <backupDir>');
    process.exit(1);
  }
  console.log('[Verify Backup]', JSON.stringify(verifyBackup(dir), null, 2));
}
