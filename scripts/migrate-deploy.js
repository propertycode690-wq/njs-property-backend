import { spawnSync } from 'child_process';

const FAILED_MIGRATION_TO_RECOVER = '20261204_p126_phone_email_dashboard_indexes';

function runPrisma(args) {
  const result = spawnSync('npx', ['--no-install', 'prisma', ...args], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });

  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);

  if (result.error) {
    console.error(`[migrate-deploy] Failed to spawn prisma: ${result.error.message}`);
    return { status: 1, output: result.error.message };
  }

  return {
    status: result.status ?? 1,
    output: `${result.stdout || ''}\n${result.stderr || ''}`,
  };
}

const initial = runPrisma(['migrate', 'deploy']);
if (initial.status === 0) {
  process.exit(0);
}

const isKnownP3009 =
  initial.output.includes('P3009') &&
  initial.output.includes(FAILED_MIGRATION_TO_RECOVER);

if (!isKnownP3009) {
  process.exit(initial.status);
}

console.log(
  `[migrate-deploy] Detected failed migration ${FAILED_MIGRATION_TO_RECOVER} (P3009). Resolving as rolled-back and retrying deploy...`
);

const resolved = runPrisma([
  'migrate',
  'resolve',
  '--rolled-back',
  FAILED_MIGRATION_TO_RECOVER,
]);

if (resolved.status !== 0) {
  process.exit(resolved.status);
}

const retry = runPrisma(['migrate', 'deploy']);
process.exit(retry.status);
