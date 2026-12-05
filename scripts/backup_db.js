import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKUP_DIR = path.resolve(__dirname, '../backups');

/**
 * Daily DB + uploads backup helper.
 */
export function runBackup() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = path.join(BACKUP_DIR, stamp);
  fs.mkdirSync(outDir, { recursive: true });

  const dbUrl = new URL(process.env.DATABASE_URL || 'mysql://root:@127.0.0.1:3306/njs_db');
  const dbName = dbUrl.pathname.replace(/^\//, '');
  const sqlFile = path.join(outDir, `${dbName}.sql`);

  const cmd = `mysqldump -h ${dbUrl.hostname} -P ${dbUrl.port || 3306} -u ${dbUrl.username || 'root'} ${
    dbUrl.password ? `-p${dbUrl.password}` : ''
  } --single-transaction ${dbName} > "${sqlFile}"`;

  execSync(cmd, { stdio: 'inherit', shell: true });
  return { outDir, sqlFile };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const res = runBackup();
  console.log('[Backup] Created:', res);
}
