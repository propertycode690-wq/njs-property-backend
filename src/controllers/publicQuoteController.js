import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { calculateQuoteEstimate } from '../services/quoteEngineService.js';
import { ensureCustomerUser } from '../services/customerUserService.js';
import { notifyAdmins } from '../services/adminNotificationService.js';
import { sendStage1WelcomeEmail } from '../services/twoStageEmailService.js';
import { generateJobReference, generateTermReference, generateInvoiceNumber } from '../utils/references.js';
import { renderTermsFromTemplate } from '../services/termsTemplateService.js';

const estimateSchema = z.object({
  postcode: z.string().trim().min(2).max(16),
  propertyType: z.string().trim().max(64).optional().default('all'),
  bedrooms: z.coerce.number().int().min(0).max(30).optional().default(3),
  ageBand: z.string().trim().max(64).optional().default('all'),
  propertyAge: z.coerce.number().int().min(1000).max(2100).optional(),
  propertyValue: z.union([z.string(), z.number()]).optional(),
  approxValue: z.union([z.string(), z.number()]).optional(),
  serviceType: z.string().trim().min(1).max(160),
  listedBuilding: z.boolean().optional().default(false),
  unusualProperty: z.boolean().optional().default(false),
  extras: z.array(z.string()).optional().default([]),
});

const acceptSchema = estimateSchema.extend({
  customerName: z.string().trim().min(2).max(160),
  customerEmail: z.string().trim().email(),
  customerPhone: z.string().trim().max(40).optional().default(''),
  propertyAddress: z.string().trim().min(3).max(255),
  mode: z.enum(['accept', 'manual_review']).optional().default('accept'),
  notes: z.string().trim().max(2000).optional().default(''),
});

export const postQuoteEstimate = async (req, res, next) => {
  try {
    const parsed = estimateSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues[0]?.message || 'Invalid quote estimate parameters');
    }

    const estimate = await calculateQuoteEstimate(parsed.data);
    return ApiResponse.success(res, estimate, 'Quote estimate calculated');
  } catch (error) {
    next(error);
  }
};

export const postQuoteAccept = async (req, res, next) => {
  try {
    const parsed = acceptSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues[0]?.message || 'Invalid quote acceptance payload');
    }

    const data = parsed.data;
    const estimate = await calculateQuoteEstimate(data);
    const cleanPostcode = data.postcode.toUpperCase();

    const customerUser = await ensureCustomerUser({
      email: data.customerEmail.toLowerCase(),
      name: data.customerName,
      phone: data.customerPhone,
    });

    const leadRef = `NJS-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

    // Manual review path: create Lead only + notify admins
    if (estimate.manualReviewRequired || data.mode === 'manual_review') {
      const lead = await prisma.lead.create({
        data: {
          reference: leadRef,
          clientName: data.customerName,
          clientEmail: data.customerEmail.toLowerCase(),
          clientPhone: data.customerPhone || null,
          propertyAddress: data.propertyAddress,
          postcode: cleanPostcode,
          serviceType: estimate.service || data.serviceType,
          propertyType: data.propertyType || null,
          source: 'WEBSITE',
          status: 'NEW',
        },
      });

      await notifyAdmins('QUOTE_REQUEST', {
        customerName: data.customerName,
        customerEmail: data.customerEmail,
        customerPhone: data.customerPhone,
        serviceType: lead.serviceType,
        propertyAddress: data.propertyAddress,
        propertyPostcode: cleanPostcode,
        propertyType: data.propertyType,
        bedrooms: data.bedrooms,
        estimatedValue: data.estimatedValue,
        notes: data.notes,
        source: 'Instant Quote Calculator (Manual Review)',
        jobReference: lead.reference,
        summary: `${data.customerName} (${cleanPostcode}) requested manual review for ${lead.serviceType}.`,
        link: '/admin/leads',
      });

      sendStage1WelcomeEmail({ lead }).catch(() => {});

      return ApiResponse.created(
        res,
        {
          manualReviewRequired: true,
          reason: estimate.reason || 'Manual review requested',
          leadReference: lead.reference,
          leadId: lead.id,
        },
        'Manual review request submitted'
      );
    }

    // Authoritative instant-quote accept path: Lead + Job + Quote(ACCEPTED) + Term + Invoice
    const baseFeeDec = new Prisma.Decimal(estimate.priceExclVat);
    const vatRateDec = new Prisma.Decimal(estimate.vatRate);
    const vatAmountDec = new Prisma.Decimal(estimate.vatAmount);
    const totalAmountDec = new Prisma.Decimal(estimate.totalInclVat);
    const quoteRef = `QUO-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

    const result = await prisma.$transaction(async (tx) => {
      const lead = await tx.lead.create({
        data: {
          reference: leadRef,
          clientName: data.customerName,
          clientEmail: data.customerEmail.toLowerCase(),
          clientPhone: data.customerPhone || null,
          propertyAddress: data.propertyAddress,
          postcode: cleanPostcode,
          serviceType: estimate.service,
          propertyType: data.propertyType || null,
          source: 'WEBSITE',
          status: 'CONVERTED',
        },
      });

      const jobRef = await generateJobReference(tx);
      const job = await tx.job.create({
        data: {
          reference: jobRef,
          leadId: lead.id,
          clientId: customerUser?.status === 'ACTIVE' ? customerUser.id : null,
          clientName: data.customerName,
          clientEmail: data.customerEmail.toLowerCase(),
          clientPhone: data.customerPhone || null,
          propertyAddress: data.propertyAddress,
          postcode: cleanPostcode,
          serviceType: estimate.service,
          stage: 'QUOTE_ACCEPTED',
        },
      });

      const quote = await tx.quote.create({
        data: {
          reference: quoteRef,
          jobId: job.id,
          leadId: lead.id,
          rateCardId: estimate.rateCardId,
          calculationBreakdown: JSON.stringify(estimate),
          baseFee: baseFeeDec,
          vatRate: vatRateDec,
          vatAmount: vatAmountDec,
          totalAmount: totalAmountDec,
          inclusions: JSON.stringify(estimate.inclusions || []),
          status: 'ACCEPTED',
          validUntil: new Date(estimate.validUntil),
          acceptedAt: new Date(),
        },
      });

      const termRef = await generateTermReference(tx);
      const renderedTerms = await renderTermsFromTemplate({
        serviceType: estimate.service,
        job,
        quote,
      });

      const term = await tx.term.create({
        data: {
          reference: termRef,
          jobId: job.id,
          clientName: data.customerName,
          clientEmail: data.customerEmail.toLowerCase(),
          documentTitle: renderedTerms.documentTitle,
          templateId: renderedTerms.templateId,
          templateVersion: renderedTerms.templateVersion,
          content: renderedTerms.renderedContent,
          signed: false,
        },
      });

      const invNumber = await generateInvoiceNumber(tx);
      const invoice = await tx.invoice.create({
        data: {
          invoiceNumber: invNumber,
          jobId: job.id,
          clientName: data.customerName,
          clientEmail: data.customerEmail.toLowerCase(),
          subtotal: baseFeeDec,
          vatAmount: vatAmountDec,
          total: totalAmountDec,
          status: 'PENDING',
        },
      });

      await tx.auditLog.create({
        data: {
          jobId: job.id,
          userId: customerUser?.id || null,
          action: 'INSTANT_QUOTE_ACCEPTED',
          details: `Instant quote ${quote.reference} accepted (£${totalAmountDec.toFixed(2)} incl. VAT) via rate card #${estimate.rateCardId}. Terms ${term.reference} & Invoice ${invoice.invoiceNumber} created.`,
        },
      });

      return { lead, job, quote, term, invoice };
    });

    await notifyAdmins('QUOTE_ACCEPTED', {
      customerName: data.customerName,
      customerEmail: data.customerEmail,
      customerPhone: data.customerPhone,
      serviceType: estimate.service,
      propertyAddress: data.propertyAddress,
      propertyPostcode: cleanPostcode,
      propertyType: data.propertyType,
      bedrooms: data.bedrooms,
      amount: `£${totalAmountDec.toFixed(2)} incl. VAT`,
      source: 'Instant Quote Calculator',
      jobReference: result.quote.reference,
      summary: `${data.customerName} accepted £${totalAmountDec.toFixed(2)} incl. VAT for ${estimate.service} (${cleanPostcode}).`,
      link: '/admin/quotes',
    });

    sendStage1WelcomeEmail({ lead: result.lead }).catch(() => {});

    return ApiResponse.created(
      res,
      {
        manualReviewRequired: false,
        referenceId: result.lead.reference,
        leadId: result.lead.id,
        jobId: result.job.id,
        jobReference: result.job.reference,
        quoteId: result.quote.id,
        quoteReference: result.quote.reference,
        termId: result.term.id,
        termReference: result.term.reference,
        invoiceNumber: result.invoice.invoiceNumber,
        estimate,
      },
      'Instant quote accepted and Terms of Engagement generated'
    );
  } catch (error) {
    next(error);
  }
};
