import bcrypt from 'bcryptjs';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { sendStage1WelcomeEmail } from '../services/twoStageEmailService.js';
import { logActivity } from '../services/activityService.js';
import { ensureCustomerUser, ensureContactRecord } from '../services/customerUserService.js';
import { normalizeUkPhoneForStorage } from '../utils/phoneNormalizer.js';
import { notifyAdmins } from '../services/adminNotificationService.js';

/**
 * Public Website Enquiry & Quote Submission Controller
 * Captures quote / contact enquiries without requiring user login,
 * optionally saves as a CRM Lead if database is reachable, and dispatches
 * email notification to info@njspropertygroup.com.
 */
export const submitPublicEnquiry = async (req, res, next) => {
  try {
    const body = req.body || {};
    const enquiryCategory =
      body.enquiryCategory === 'EXPERT_WITNESS' ? 'EXPERT_WITNESS' : 'SURVEY_QUOTE';

    const customerName = String(body.customerName || body.contactName || '').trim();
    const customerEmail = String(body.customerEmail || body.contactEmail || '')
      .trim()
      .toLowerCase();
    const customerPhone = String(body.customerPhone || body.contactPhone || '').trim();
    const propertyPostcode = String(body.propertyPostcode || body.postcode || '')
      .trim()
      .toUpperCase();
    const propertyAddress = String(
      body.propertyAddress || body.propertyLocation || propertyPostcode || ''
    ).trim();
    const serviceName = String(
      body.serviceName || body.serviceId || body.disputeType || 'RICS Property Survey'
    ).trim();
    const propertyType = body.propertyType ? String(body.propertyType).trim() : null;
    const approxBedrooms = body.approxBedrooms ? String(body.approxBedrooms).trim() : null;
    const timescale = body.timescale ? String(body.timescale).trim() : null;
    const additionalNotes = String(body.additionalNotes || body.caseSummary || '').trim();

    if (!customerName || !customerEmail) {
      throw ApiError.badRequest('Customer name and email address are required.');
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(customerEmail)) {
      throw ApiError.badRequest('Please enter a valid email address.');
    }

    if (enquiryCategory === 'SURVEY_QUOTE' && !propertyPostcode && !propertyAddress) {
      throw ApiError.badRequest('Property address or UK postcode is required.');
    }

    const prefix = enquiryCategory === 'SURVEY_QUOTE' ? 'NJS' : 'ENQ';
    const referenceId = `${prefix}-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

    const normalizedCustomerPhone = customerPhone ? normalizeUkPhoneForStorage(customerPhone) || customerPhone : null;

    // Ensure customer account is provisioned in DB users table (Status: PENDING)
    let customerUser = null;
    try {
      customerUser = await ensureCustomerUser({
        email: customerEmail,
        name: customerName,
        phone: normalizedCustomerPhone || '',
      });
    } catch (userErr) {
      console.error('[publicEnquiry] Customer account provisioning error:', userErr.message);
    }
    await ensureContactRecord({
      email: customerEmail,
      name: customerName,
      phone: normalizedCustomerPhone,
    }).catch((err) => console.error('[publicEnquiry] ensureContactRecord error:', err.message));
    const isExistingUser = Boolean(customerUser && customerUser.status === 'ACTIVE');

    // Persist Lead information strictly to MySQL CRM leads table (Core data write: must succeed)
    const createdLead = await prisma.lead.create({
      data: {
        reference: referenceId,
        clientName: customerName,
        clientEmail: customerEmail,
        clientPhone: normalizedCustomerPhone,
        propertyAddress: propertyAddress || propertyPostcode || 'UK Property Enquiry',
        postcode: propertyPostcode || 'N/A',
        serviceType: serviceName,
        propertyType: propertyType || body.instructingRole || null,
        source: 'WEBSITE',
        status: 'NEW',
      },
    });
    const dbSaved = true;

    await logActivity({
      leadId: createdLead.id,
      type: 'ENQUIRY_RECEIVED',
      actorType: 'CUSTOMER',
      summary: `Enquiry received (WEBSITE) for ${createdLead.propertyAddress}`,
      dedupeKey: `enquiry-${createdLead.id}`,
      metadata: { source: 'WEBSITE', serviceType: serviceName },
    }).catch(() => {});

    // P39 Stage 1: Welcome / Enquiry Received email to customer ONLY (no price, no portal link, per-service attachments)
    let emailResult = null;
    try {
      emailResult = await sendStage1WelcomeEmail({ lead: createdLead });
    } catch (mailErr) {
      console.error('[publicEnquiry] Stage 1 welcome email failed:', mailErr.message);
      emailResult = { success: false, emailSent: false, error: mailErr.message };
    }

    // In-App Notification for Client (if existing user) & Admin
    try {
      if (customerUser) {
        await prisma.notification.create({
          data: {
            userId: customerUser.id,
            role: 'CUSTOMER',
            title: 'Quote Request Received',
            desc: `Your quote request for ${serviceName} (${propertyAddress || propertyPostcode || 'Subject Property'}) has been logged. Ref: ${referenceId}`,
            type: 'ENQUIRY',
            link: '/customer/my-quotations',
          },
        });
      }

      await notifyAdmins('QUOTE_REQUEST', {
        customerName,
        customerEmail,
        customerPhone,
        serviceType: serviceName,
        propertyAddress,
        propertyPostcode,
        propertyType,
        bedrooms: approxBedrooms,
        timescale,
        notes: additionalNotes,
        source: '/request-quote',
        jobReference: referenceId,
        summary: `New enquiry for ${serviceName} at ${propertyAddress || propertyPostcode || 'UK'}. Ref: ${referenceId}`,
        link: '/admin/leads/enquiries',
      });
    } catch (notifErr) {
      console.error('[publicEnquiry] In-app notification creation failed:', notifErr.message);
    }

    return ApiResponse.created(
      res,
      {
        referenceId,
        timestamp: new Date().toISOString(),
        dbSaved,
        isExistingUser,
        customerEmail,
        customerName,
        emailSent: Boolean(emailResult?.emailSent || emailResult?.success),
        emailError: emailResult?.error || null,
        emailNotification: {
          recipient: emailResult?.notifiedEmail,
          emailSent: Boolean(emailResult?.emailSent || emailResult?.success),
          emailError: emailResult?.error || null,
          provider: emailResult?.provider,
          messageId: emailResult?.messageId || null,
        },
      },
      emailResult.emailSent
        ? `Enquiry received and notification sent to ${emailResult.notifiedEmail}`
        : `Enquiry logged with reference ${referenceId}`
    );
  } catch (error) {
    next(error);
  }
};

