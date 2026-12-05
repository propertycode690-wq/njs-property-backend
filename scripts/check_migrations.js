import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MIGRATIONS_DIR = path.resolve(__dirname, '../prisma/migrations');

function stripSqlCommentsAndStrings(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/'(?:\\.|''|[^'])*'/g, "''");
}

function normalizeTableName(raw) {
  if (!raw) return null;
  const cleaned = raw.replace(/[`"[\]]/g, '').trim();
  const parts = cleaned.split('.');
  return parts[parts.length - 1].toLowerCase();
}

function hasBom(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return 'UTF-8 BOM';
  }
  if (buf.length >= 2 && ((buf[0] === 0xfe && buf[1] === 0xff) || (buf[0] === 0xff && buf[1] === 0xfe))) {
    return 'UTF-16 BOM';
  }
  return null;
}

/**
 * Inspects a Prisma migrations directory for:
 * 1. UTF-8 / UTF-16 BOM in any migration.sql
 * 2. Forward table references (REFERENCES, ALTER TABLE, CREATE INDEX ... ON)
 * 3. Unresolvable dependencies among migrations sharing the same timestamp prefix
 *
 * @param {string} [migrationsDir]
 * @returns {{ ok: boolean, errors: Array<{ file: string, reason: string }>, checkedCount: number }}
 */
export function checkMigrations(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  const errors = [];
  if (!fs.existsSync(migrationsDir)) {
    return {
      ok: false,
      errors: [{ file: migrationsDir, reason: 'Migrations directory does not exist' }],
      checkedCount: 0,
    };
  }

  const dirs = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const createdTables = new Set();
  const tableCreator = new Map(); // tableName -> migrationName

  // Track per-migration creates and external dependencies to detect same-prefix cycles
  const migrationMeta = [];

  for (const dir of dirs) {
    const sqlPath = path.join(migrationsDir, dir, 'migration.sql');
    if (!fs.existsSync(sqlPath)) continue;

    const buf = fs.readFileSync(sqlPath);
    const bomType = hasBom(buf);
    if (bomType) {
      errors.push({
        file: `${dir}/migration.sql`,
        reason: `Starts with ${bomType} (MariaDB/MySQL rejects BOM in SQL files)`,
      });
    }

    const rawSql = buf.toString('utf8').replace(/^\uFEFF/, '');
    const cleanedSql = stripSqlCommentsAndStrings(rawSql);

    // Split into statements by semicolon to preserve intra-file statement order
    const statements = cleanedSql.split(';');
    const createdInThisFile = new Set();
    const depsInThisFile = new Set();

    for (const stmt of statements) {
      const trimmed = stmt.trim();
      if (!trimmed) continue;

      // 1. Check references BEFORE adding newly created table from this statement
      //    (Except self-references inside CREATE TABLE itself, which we allow)
      const createMatch = trimmed.match(
        /^CREATE\s+(?:TEMPORARY\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"\w.]+)/i
      );
      const currentCreateTable = createMatch ? normalizeTableName(createMatch[1]) : null;

      // REFERENCES <table>
      const refRegex = /\bREFERENCES\s+([`"\w.]+)/gi;
      let m;
      while ((m = refRegex.exec(trimmed)) !== null) {
        const refTable = normalizeTableName(m[1]);
        if (refTable && refTable !== currentCreateTable && !createdTables.has(refTable)) {
          depsInThisFile.add(refTable);
          errors.push({
            file: `${dir}/migration.sql`,
            reason: `REFERENCES unknown/future table "${refTable}" (not yet created by an earlier migration)`,
          });
        }
      }

      // ALTER TABLE <table>
      const alterRegex = /\bALTER\s+TABLE\s+([`"\w.]+)/gi;
      while ((m = alterRegex.exec(trimmed)) !== null) {
        const alterTable = normalizeTableName(m[1]);
        if (alterTable && !createdTables.has(alterTable)) {
          depsInThisFile.add(alterTable);
          errors.push({
            file: `${dir}/migration.sql`,
            reason: `ALTER TABLE "${alterTable}" before it is created by an earlier migration`,
          });
        }
      }

      // CREATE [UNIQUE|FULLTEXT|SPATIAL] INDEX ... ON <table>
      const indexRegex = /\bCREATE\s+(?:UNIQUE\s+|FULLTEXT\s+|SPATIAL\s+)?INDEX\s+[`"\w.]+\s+ON\s+([`"\w.]+)/gi;
      while ((m = indexRegex.exec(trimmed)) !== null) {
        const idxTable = normalizeTableName(m[1]);
        if (idxTable && !createdTables.has(idxTable)) {
          depsInThisFile.add(idxTable);
          errors.push({
            file: `${dir}/migration.sql`,
            reason: `CREATE INDEX ON "${idxTable}" before it is created by an earlier migration`,
          });
        }
      }

      // Register newly created table after checking its statement
      if (currentCreateTable) {
        createdTables.add(currentCreateTable);
        createdInThisFile.add(currentCreateTable);
        if (!tableCreator.has(currentCreateTable)) {
          tableCreator.set(currentCreateTable, dir);
        }
      }
    }

    const prefix = dir.split('_')[0];
    migrationMeta.push({
      dir,
      prefix,
      creates: createdInThisFile,
      deps: depsInThisFile,
    });
  }

  // Check same-timestamp-prefix groups for dependency cycles or unresolvable order
  const byPrefix = new Map();
  for (const meta of migrationMeta) {
    if (!byPrefix.has(meta.prefix)) byPrefix.set(meta.prefix, []);
    byPrefix.get(meta.prefix).push(meta);
  }

  for (const [prefix, group] of byPrefix.entries()) {
    if (group.length < 2) continue;
    // Check if any pair in the same prefix has mutual/circular dependencies
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];
        const aDependsOnB = [...a.deps].some((t) => b.creates.has(t));
        const bDependsOnA = [...b.deps].some((t) => a.creates.has(t));
        if (aDependsOnB && bDependsOnA) {
          errors.push({
            file: `${a.dir}/migration.sql <-> ${b.dir}/migration.sql`,
            reason: `Circular dependency between same-prefix (${prefix}) migrations`,
          });
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    checkedCount: migrationMeta.length,
  };
}

// CLI execution
const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const targetDir = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_MIGRATIONS_DIR;
  const result = checkMigrations(targetDir);
  if (!result.ok) {
    console.error(`[check_migrations] FAILED (${result.errors.length} issue(s) across ${result.checkedCount} migrations):`);
    for (const err of result.errors) {
      console.error(`  - ${err.file}: ${err.reason}`);
    }
    process.exit(1);
  }
  console.log(`[check_migrations] OK: ${result.checkedCount} migrations verified (no BOMs, no forward references).`);
}
