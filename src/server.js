import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import app from './app.js';
import { env } from './config/env.js';
import { prisma } from './config/db.js';
import { logger } from './utils/logger.js';
import { startBookingReminderScheduler } from './services/bookingReminderJob.js';
import { startReportDueReminderScheduler } from './services/reportDueReminderJob.js';
import { startPropertyPulseScheduler } from './services/propertyPulseService.js';
import { runReviewInvitationScan } from './services/trustpilotService.js';
import { createOverdueQuoteFollowUps, sendDailyFollowUpDigest } from './services/followUpService.js';
import { getEffectiveAdmin2faPolicy } from './services/admin2faPolicyService.js';
import { checkLogoReachability } from './utils/emailLogo.js';

const PORT = env.PORT || 5000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '../prisma/migrations');

async function checkPendingMigrations() {
  try {
    if (!fs.existsSync(MIGRATIONS_DIR)) return false;
    const localMigrations = fs
      .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    if (localMigrations.length === 0) return false;
    const applied = await prisma.$queryRawUnsafe(
      'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL'
    );
    const appliedSet = new Set((applied || []).map((r) => r.migration_name));
    return localMigrations.some((name) => !appliedSet.has(name));
  } catch {
    return null;
  }
}

async function bootstrap() {
  let dbConnected = false;
  let migrationsPending = null;
  try {
    // Attempt database connectivity gracefully without crashing the server if offline
    try {
      await prisma.$connect();
      await prisma.$queryRaw`SELECT 1`;
      dbConnected = true;
      migrationsPending = await checkPendingMigrations();
      const twoFaInfo = await getEffectiveAdmin2faPolicy();
      if (twoFaInfo.isProduction && twoFaInfo.policy === 'OFF') {
        logger.warn('[SECURITY WARNING] Admin two-factor authentication is OFF in production.');
      }
    } catch (dbErr) {
      dbConnected = false;
      logger.error(`Database unreachable at startup (server will stay alive with /api/v1/health returning 503): ${dbErr.message}`);
    }

    const server = app.listen(PORT, () => {
      const migLabel = migrationsPending === null ? 'unknown' : migrationsPending ? 'yes' : 'no';
      logger.info(
        `[STARTUP] port=${PORT} | NODE_ENV=${env.NODE_ENV} | database_connected=${dbConnected ? 'yes' : 'no'} | migrations_pending=${migLabel}`
      );
      if (env.NODE_ENV === 'production') {
        checkLogoReachability().catch(() => {});
      }
    });

    server.on('error', (err) => {
      if (err && err.code === 'EADDRINUSE') {
        logger.error(
          `[STARTUP ERROR] Port ${PORT} is already in use (EADDRINUSE). Stop the existing Node/backend process (e.g., another 'node src/server.js' or 'nodemon' instance on port ${PORT}) and retry.`
        );
        process.exit(1);
      }
      logger.error(`[STARTUP ERROR] HTTP server failed: ${err?.message || err}`);
      process.exit(1);
    });

    const reminderTimer = startBookingReminderScheduler();
    const reportDueTimer = startReportDueReminderScheduler();
    startPropertyPulseScheduler();

    const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
    const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
    const trustpilotTimer =
      process.env.ENABLE_TRUSTPILOT_SCHEDULER !== 'false'
        ? setInterval(() => {
            runReviewInvitationScan({ forceNow: false }).catch((err) => {
              logger.warn(`[TRUSTPILOT SCHEDULER] scan failed: ${err?.message || err}`);
            });
          }, SIX_HOURS_MS)
        : null;
    if (trustpilotTimer?.unref) trustpilotTimer.unref();

    const followUpTimer =
      process.env.ENABLE_FOLLOWUP_SCHEDULER === 'true'
        ? setInterval(async () => {
            try {
              await createOverdueQuoteFollowUps();
              await sendDailyFollowUpDigest();
            } catch (err) {
              logger.warn(`[FOLLOWUP SCHEDULER] digest failed: ${err?.message || err}`);
            }
          }, TWENTY_FOUR_HOURS_MS)
        : null;
    if (followUpTimer?.unref) followUpTimer.unref();

    // Graceful Shutdown Handlers
    const shutdown = async (signal) => {
      logger.info(`${signal} signal received. Closing HTTP server and database pool...`);
      if (reminderTimer) clearInterval(reminderTimer);
      if (reportDueTimer) clearInterval(reportDueTimer);
      if (trustpilotTimer) clearInterval(trustpilotTimer);
      if (followUpTimer) clearInterval(followUpTimer);
      server.close(async () => {
        await prisma.$disconnect();
        logger.info('Database pool closed. Exiting process.');
        process.exit(0);
      });
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (error) {
    logger.error('Failed to initialize server or connect to MySQL database:', error);
    process.exit(1);
  }
}

bootstrap();

