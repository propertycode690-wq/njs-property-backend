import { PrismaClient } from '@prisma/client';

// Safety Guard: Block any non-local or live Railway database in development mode
const dbUrl = (process.env.DATABASE_URL || '').toLowerCase();
const liveKeywords = ['railway', 'rlwy.net', 'proxy.rlwy'];
const isExplicitLive = liveKeywords.some((k) => dbUrl.includes(k));
const isLocalhost = dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1');

if ((isExplicitLive || !isLocalhost) && process.env.NODE_ENV === 'development') {
  console.error('\n=============================================================');
  console.error('🚨 CRITICAL SAFETY GUARD: Live DB detected, blocked in local mode');
  console.error(`DATABASE_URL is not pointed to 127.0.0.1 or localhost.`);
  console.error('Server process terminated immediately to prevent any live data changes.');
  console.error('=============================================================\n');
  process.exit(1);
}

const buildPooledDbUrl = (rawUrl) => {
  if (!rawUrl || rawUrl.includes('connection_limit=')) return rawUrl;
  const sep = rawUrl.includes('?') ? '&' : '?';
  return `${rawUrl}${sep}connection_limit=20&pool_timeout=30`;
};

const prismaClientSingleton = () => {
  const pooledUrl = buildPooledDbUrl(process.env.DATABASE_URL);
  return new PrismaClient({
    ...(pooledUrl ? { datasources: { db: { url: pooledUrl } } } : {}),
    transactionOptions: {
      maxWait: 10000,
      timeout: 20000,
    },
    log: process.env.DEBUG_PRISMA === 'true' ? ['query', 'error', 'warn'] : ['error', 'warn'],
  });
};

const globalForPrisma = globalThis;

export const prisma = globalForPrisma.prisma ?? prismaClientSingleton();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

export default prisma;
