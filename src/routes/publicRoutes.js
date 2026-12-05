import { Router } from 'express';
import { submitPublicEnquiry } from '../controllers/publicEnquiryController.js';
import { postQuoteEstimate, postQuoteAccept } from '../controllers/publicQuoteController.js';
import { getPublicTrustpilotConfig, getPublicWhatsAppConfig } from '../controllers/trustpilotController.js';
import { downloadBuyerChecklistPdf } from '../controllers/publicChecklistController.js';
import { getPublicPropertyIntelligence } from '../controllers/publicIntelligenceController.js';
import { getPublicPropertyPulse, getPublicPropertyPulseBySlug } from '../controllers/propertyPulseController.js';
import { getPublicCompanySettings } from '../controllers/settingsController.js';
import { publicEnquiryRateLimiter } from '../middlewares/rateLimiter.js';

const router = Router();

// Public Website Quote & Contact Enquiry Endpoint (no authentication required)
router.post('/enquiries', publicEnquiryRateLimiter, submitPublicEnquiry);
router.post('/enquiry', publicEnquiryRateLimiter, submitPublicEnquiry);
router.post('/quote-estimate', publicEnquiryRateLimiter, postQuoteEstimate);
router.post('/quote-accept', publicEnquiryRateLimiter, postQuoteAccept);
router.get('/trustpilot', getPublicTrustpilotConfig);
router.get('/whatsapp', getPublicWhatsAppConfig);
router.get('/buyer-checklist.pdf', downloadBuyerChecklistPdf);
router.get('/property-intelligence', publicEnquiryRateLimiter, getPublicPropertyIntelligence);
router.get('/property-pulse', getPublicPropertyPulse);
router.get('/property-pulse/:slug', getPublicPropertyPulseBySlug);
router.get('/company-settings', getPublicCompanySettings);

export default router;

