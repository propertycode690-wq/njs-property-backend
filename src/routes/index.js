import { Router } from 'express';
import { prisma } from '../config/db.js';
import authRoutes from './authRoutes.js';
import dashboardRoutes from './dashboardRoutes.js';
import usersAndRolesRoutes from './usersAndRolesRoutes.js';
import companiesRoutes from './companiesRoutes.js';
import surveyorsRoutes from './surveyorsRoutes.js';
import crmAndLeadsRoutes from './crmAndLeadsRoutes.js';
import surveyJobsRoutes from './surveyJobsRoutes.js';
import messagesRoutes from './messagesRoutes.js';
import quotationsAndPaymentsRoutes from './quotationsAndPaymentsRoutes.js';
import termsAndDocumentsRoutes from './termsAndDocumentsRoutes.js';
import reportsAndAnalyticsRoutes from './reportsAndAnalyticsRoutes.js';
import settingsRoutes from './settingsRoutes.js';
import customerRouter from './customer/index.js';
import surveyorRouter from './surveyor/index.js';
import uploadRoutes from './uploadRoutes.js';
import documentRoutes from './documentRoutes.js';
import postcodeRoutes from './postcodeRoutes.js';
import publicRoutes from './publicRoutes.js';
import notificationRoutes from './notificationRoutes.js';
import searchRoutes from './searchRoutes.js';
import availabilityRoutes from './availabilityRoutes.js';
import bookingChangeRoutes from './bookingChangeRoutes.js';
import propertyPulseRoutes from './propertyPulseRoutes.js';
import { contactsRouter, propertiesRouter } from './crmEntitiesRoutes.js';
import { handleEmailWebhook } from '../controllers/emailWebhookController.js';
import gmailOauthRoutes from './gmailOauthRoutes.js';
import { webhookRateLimiter } from '../middlewares/rateLimiter.js';

const router = Router();

// Master Health Check & Service Info (includes live MySQL connectivity check)
router.get('/health', async (req, res) => {
  const startedAt = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    return res.status(200).json({
      status: 'healthy',
      database: 'connected',
      latencyMs: Date.now() - startedAt,
      uptimeSeconds: Math.round(process.uptime()),
      environment: process.env.NODE_ENV || 'development',
      timestamp: new Date().toISOString(),
      service: 'NJS Property Group API',
    });
  } catch (err) {
    const reason = process.env.NODE_ENV === 'production' ? 'Database check failed' : err.message;
    return res.status(503).json({
      status: 'unhealthy',
      database: 'disconnected',
      reason,
      latencyMs: Date.now() - startedAt,
      timestamp: new Date().toISOString(),
      service: 'NJS Property Group API',
      error: reason,
    });
  }
});

// Authentication Endpoint
router.use('/auth', authRoutes);

// Email Provider Webhook (signature verified + rate limited)
router.post('/webhooks/email', webhookRateLimiter, handleEmailWebhook);

// Gmail OAuth connect & callback helper
router.use('/gmail', gmailOauthRoutes);

// Sanitized Client Error Reporting (rate limited, no personal data)
router.post('/client-errors', webhookRateLimiter, (req, res) => {
  const { errorId, message, route, userRole } = req.body || {};
  console.error(
    JSON.stringify({
      level: 'error',
      event: 'CLIENT_ERROR_BOUNDARY',
      timestamp: new Date().toISOString(),
      errorId: String(errorId || 'ERR-UNKNOWN').slice(0, 40),
      message: String(message || 'Unknown client error').slice(0, 300),
      route: String(route || '/').slice(0, 120),
      userRole: String(userRole || 'ANONYMOUS').slice(0, 30),
    })
  );
  return res.status(202).json({ success: true, received: true });
});

// Superadmin Menu 1: Dashboard
router.use('/dashboard', dashboardRoutes);

// Superadmin Menu 2: Users & Roles
router.use('/users-and-roles', usersAndRolesRoutes);

// Superadmin Menu 3: Companies
router.use('/companies', companiesRoutes);
router.use('/contacts', contactsRouter);
router.use('/properties', propertiesRouter);

// Superadmin Menu 4: Surveyors
router.use('/surveyors', surveyorsRoutes);

// Superadmin Menu 5: CRM & Leads
router.use('/crm-and-leads', crmAndLeadsRoutes);

// Superadmin Menu 6: Survey Jobs
router.use('/survey-jobs', surveyJobsRoutes);

// Superadmin Menu 7: Messages Inbox
router.use('/messages', messagesRoutes);

// Superadmin Menu 8: Quotations & Payments
router.use('/quotations-and-payments', quotationsAndPaymentsRoutes);

// Superadmin Menu 9: Terms & Documents
router.use('/terms-and-documents', termsAndDocumentsRoutes);

// Superadmin Menu 10: Reports & Analytics
router.use('/reports-and-analytics', reportsAndAnalyticsRoutes);

// Superadmin Menu 11: Settings
router.use('/settings', settingsRoutes);

// Availability, Slots, Diary & Overlap-Safe Booking
router.use('/availability', availabilityRoutes);
router.use('/booking-changes', bookingChangeRoutes);

// Customer Portal (All 14 Menus with Strict Data Isolation)
router.use('/customer', customerRouter);

// Surveyor Portal (All 6 Menus with Strict Workload & Assignment Isolation)
router.use('/surveyor', surveyorRouter);

// Local File Uploads (Protected Server Disk Storage)
router.use('/uploads', uploadRoutes);

// Protected Document Downloads & Uploads
router.use('/documents', documentRoutes);

// UK Postcode & Address Lookup
router.use('/postcodes', postcodeRoutes);

// Public Website Quote & Contact Enquiries (Notifications to info@njspropertygroup.com)
router.use('/public', publicRoutes);

// Role-Based Notifications
router.use('/notifications', notificationRoutes);

// Global Search API
router.use('/search', searchRoutes);

// Property Pulse Admin Curation & NJS Commentary
router.use('/property-pulse', propertyPulseRoutes);

export default router;
