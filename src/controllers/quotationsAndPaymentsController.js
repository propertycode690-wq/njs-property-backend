import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { getCompanyConfig } from '../config/companyConfig.js';
import { logActivity } from '../services/activityService.js';
import { issueQuote } from '../services/quoteService.js';
import { renderStage2QuoteEmail, sendStage2QuoteIssuedEmail } from '../services/twoStageEmailService.js';
import {
  sendQuoteAcceptedEmail,
  sendInvoiceReceiptEmail,
  sendPortalActivationEmail,
} from '../services/emailService.js';
import { ensureCustomerUser, generateActivationToken } from '../services/customerUserService.js';
import { notifyAdmins } from '../services/adminNotificationService.js';
import { transitionJobStage } from '../utils/jobTransitions.js';
import { formatClientPartyLabel } from '../utils/clientParty.js';
import { getBankDetails } from '../utils/bankDetails.js';

/**
 * Superadmin Menu 8: Quotations & Payments (UK 20% VAT, Invoicing & BACS)
 */
export const getQuotesList = async (req, res, next) => {
  try {
    const { status } = req.query;
    const where = { deletedAt: null };
    if (status) where.status = status.toUpperCase();

    const quotes = await prisma.quote.findMany({
      where,
      include: {
        job: {
          select: {
            id: true,
            reference: true,
            propertyAddress: true,
            postcode: true,
            clientName: true,
            clientEmail: true,
            clientPhone: true,
            serviceType: true,
            lead: {
              select: {
                clientType: true,
                clientCompanyName: true,
                clientCompanyAddress: true,
                clientHomeAddress: true,
                clientHomePostcode: true,
                postcode: true,
              },
            },
          },
        },
        lead: {
          select: {
            id: true,
            reference: true,
            clientName: true,
            clientEmail: true,
            clientPhone: true,
            propertyAddress: true,
            postcode: true,
            serviceType: true,
            clientType: true,
            clientCompanyName: true,
            clientCompanyAddress: true,
            clientHomeAddress: true,
            clientHomePostcode: true,
            sourceData: {
              select: {
                lsdEstimate: true,
                lsdEstimate2: true,
                lsdFee: true,
                duff: true,
                duplicate: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return ApiResponse.success(res, { quotes, total: quotes.length });
  } catch (error) {
    next(error);
  }
};

export const getInvoicesList = async (req, res, next) => {
  try {
    const { status } = req.query;
    const where = {};
    if (status) where.status = status.toUpperCase();

    const [invoices, bankDetails] = await Promise.all([
      prisma.invoice.findMany({
        where,
        include: {
          job: {
            select: {
              id: true,
              reference: true,
              propertyAddress: true,
              postcode: true,
              clientName: true,
              clientEmail: true,
              clientPhone: true,
              serviceType: true,
              lead: {
                select: {
                  clientType: true,
                  clientCompanyName: true,
                  clientCompanyAddress: true,
                  clientHomeAddress: true,
                  clientHomePostcode: true,
                  postcode: true,
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      getBankDetails(),
    ]);

    return ApiResponse.success(res, { invoices, total: invoices.length, bankDetails });
  } catch (error) {
    next(error);
  }
};

export const getQuotationsAndPaymentsMetrics = async (req, res, next) => {
  try {
    const [totalQuoted, paidInvoices, pendingInvoices] = await Promise.all([
      prisma.quote.aggregate({
        where: { deletedAt: null },
        _sum: { totalAmount: true },
      }),
      prisma.invoice.aggregate({
        where: { status: 'PAID' },
        _sum: { total: true },
        _count: { id: true },
      }),
      prisma.invoice.aggregate({
        where: { status: 'PENDING' },
        _sum: { total: true },
        _count: { id: true },
      }),
    ]);

    return ApiResponse.success(res, {
      totalQuotedValue: `£${(totalQuoted._sum.totalAmount || 0).toLocaleString()}`,
      paidRevenue: `£${(paidInvoices._sum.total || 0).toLocaleString()}`,
      paidCount: paidInvoices._count.id,
      outstandingAmount: `£${(pendingInvoices._sum.total || 0).toLocaleString()}`,
      outstandingCount: pendingInvoices._count.id,
    });
  } catch (error) {
    next(error);
  }
};

export const previewQuoteEmail = async (req, res, next) => {
  try {
    const {
      leadId,
      jobId,
      baseFee = 0,
      discount = 0,
      surveyType,
      clientName,
      clientEmail,
      propertyAddress,
      isLsdSource = false,
      lsdEstimate = null,
      clientType,
      clientCompanyName,
      additionalClients,
    } = req.body || {};

    let resolvedClientType = clientType;
    let resolvedCompanyName = clientCompanyName;
    let resolvedAdditionalClients = additionalClients;
    if (!resolvedClientType && (leadId || jobId)) {
      const parsedL = leadId && /^\d+$/.test(String(leadId)) ? parseInt(leadId, 10) : null;
      const parsedJ = jobId && /^\d+$/.test(String(jobId)) ? parseInt(jobId, 10) : null;
      const [dbLead, dbJob] = await Promise.all([
        parsedL ? prisma.lead.findUnique({ where: { id: parsedL }, select: { clientType: true, clientCompanyName: true, additionalClients: true } }) : null,
        parsedJ ? prisma.job.findUnique({ where: { id: parsedJ }, select: { clientType: true, clientCompanyName: true, additionalClients: true } }) : null,
      ]);
      resolvedClientType = dbJob?.clientType || dbLead?.clientType || 'INDIVIDUAL';
      resolvedCompanyName = dbJob?.clientCompanyName || dbLead?.clientCompanyName || '';
      resolvedAdditionalClients = dbJob?.additionalClients || dbLead?.additionalClients || [];
    }

    const previewPartyName = formatClientPartyLabel({
      clientName: clientName || 'Valued Client',
      clientType: resolvedClientType || 'INDIVIDUAL',
      clientCompanyName: resolvedCompanyName || '',
      additionalClients: resolvedAdditionalClients || [],
    });

    const company = await getCompanyConfig();
    const parsedBaseFee = Math.max(0, parseFloat(baseFee) || 0);
    const parsedDiscount = Math.max(0, parseFloat(discount) || 0);
    const subtotal = Math.max(0, Math.round((parsedBaseFee - parsedDiscount) * 100) / 100);
    const vatRate = company.vatStatus === 'REGISTERED' ? 0.2 : 0;
    const vatAmount = Math.round(subtotal * vatRate * 100) / 100;
    const totalAmount = Math.round((subtotal + vatAmount) * 100) / 100;

    const frontendBase = (process.env.CLIENT_URL || process.env.FRONTEND_URL || 'http://localhost:5175').split(',')[0];
    const quoteLink = `${frontendBase}/customer/my-quotations?leadId=${leadId || ''}&jobId=${jobId || ''}`;

    const rendered = await renderStage2QuoteEmail({
      clientName: previewPartyName,
      propertyAddress: propertyAddress || 'Subject Property',
      serviceType: surveyType || 'RICS Level 2 Home Survey',
      quoteLink,
      vatStatus: company.vatStatus,
      baseFee: parsedBaseFee,
      discount: parsedDiscount,
      vatAmount,
      totalAmount,
      isLsdSource: Boolean(isLsdSource),
      lsdEstimate,
    });

    return ApiResponse.success(res, {
      subject: rendered.subject,
      html: rendered.html,
      bodyHtml: rendered.bodyHtml,
      subtotal,
      vatAmount,
      totalAmount,
      vatRate,
      to: clientEmail || '',
    });
  } catch (error) {
    next(error);
  }
};

export const createQuote = async (req, res, next) => {
  try {
    const {
      jobId,
      leadId,
      baseFee,
      discount = 0,
      surveyType,
      inclusions,
      validDays = 30,
      clientEmail,
      clientName,
      clientPhone,
      propertyAddress,
    } = req.body;

    if (!baseFee || parseFloat(baseFee) <= 0) {
      throw ApiError.badRequest('Valid base inspection fee is required');
    }

    const validUntil = new Date();
    validUntil.setDate(validUntil.getDate() + validDays);

    const result = await issueQuote({
      leadId,
      jobId,
      baseFee,
      discount,
      serviceType: surveyType,
      inclusions: inclusions ? (typeof inclusions === 'string' ? inclusions : JSON.stringify(inclusions)) : undefined,
      validUntil,
      issuedBy: req.user?.id,
      clientEmail,
      clientName,
      clientPhone,
      propertyAddress,
    });

    const { quote, emailSent, emailError } = result;
    const recipientEmail = quote.lead?.clientEmail || quote.job?.clientEmail || '';

    return ApiResponse.created(
      res,
      { quote, emailSent, emailError, recipientEmail },
      emailSent
        ? `Quote ${quote.reference} issued and formal proposal emailed to client`
        : `Quote ${quote.reference} issued in portal (Email delivery: ${emailError || 'Resend not configured'})`
    );
  } catch (error) {
    next(error);
  }
};

export const updateQuote = async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      baseFee,
      discount,
      extras,
      surveyType,
      clientName,
      clientEmail,
      clientPhone,
      propertyAddress,
    } = req.body;

    let quoteId = parseInt(id, 10);
    let quote = null;

    if (!isNaN(quoteId)) {
      quote = await prisma.quote.findUnique({ where: { id: quoteId } });
    }

    if (!quote) {
      quote = await prisma.quote.findFirst({ where: { reference: String(id) } });
    }

    if (!quote) {
      throw ApiError.notFound('Quotation record not found');
    }

    const currentFee = baseFee !== undefined ? parseFloat(baseFee) : quote.baseFee;
    const currentDiscount = discount !== undefined ? Math.max(0, parseFloat(discount)) : 0;

    let extrasTotal = 0;
    if (Array.isArray(extras)) {
      extrasTotal = extras.reduce((sum, item) => sum + (parseFloat(item.amount) || 0), 0);
    }

    const company = await getCompanyConfig();
    const subtotal = Math.max(0, currentFee + extrasTotal - currentDiscount);
    const vatRate = company.vatStatus === 'REGISTERED' ? 20.0 : 0.0;
    const vatAmount = parseFloat(((subtotal * vatRate) / 100).toFixed(2));
    const totalAmount = parseFloat((subtotal + vatAmount).toFixed(2));

    let parsedInclusions = {};
    try {
      if (quote.inclusions) {
        parsedInclusions = JSON.parse(quote.inclusions);
      }
    } catch {
      // Harmless: Inclusions may be legacy plain text string or invalid JSON, fall back to empty object
      parsedInclusions = {};
    }

    const updatedInclusions = {
      ...parsedInclusions,
      ...(clientName ? { client: clientName } : {}),
      ...(clientEmail ? { clientEmail } : {}),
      ...(clientPhone ? { clientPhone } : {}),
      ...(propertyAddress ? { property: propertyAddress } : {}),
      ...(surveyType ? { surveyType } : {}),
      discount: currentDiscount,
      extras: Array.isArray(extras) ? extras : parsedInclusions.extras || [],
    };

    const updated = await prisma.quote.update({
      where: { id: quote.id },
      data: {
        baseFee: currentFee,
        vatRate,
        vatAmount,
        totalAmount,
        inclusions: JSON.stringify(updatedInclusions),
      },
      include: {
        job: true,
        lead: true,
      },
    });

    if (updated.leadId) {
      try {
        await prisma.lead.update({
          where: { id: updated.leadId },
          data: { estimatedValue: totalAmount },
        });
      } catch (err) {
        console.error('[quotationsAndPayments] Failed to sync estimatedValue to lead:', err.message);
      }
    }

    if (updated.jobId) {
      try {
        await prisma.invoice.updateMany({
          where: { jobId: updated.jobId, status: { not: 'PAID' } },
          data: { subtotal, vatAmount, total: totalAmount },
        });
      } catch (err) {
        console.error('[quotationsAndPayments] Failed to sync fee updates to non-paid invoices:', err.message);
      }
    }

    return ApiResponse.success(
      res,
      { quote: updated },
      `Quotation ${quote.reference} updated to £${totalAmount.toFixed(2)}${company.vatStatus === 'REGISTERED' ? ' (inc. 20% VAT)' : ''}`
    );
  } catch (error) {
    next(error);
  }
};

const ALLOWED_QUOTE_STATUSES = new Set(['DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'SUPERSEDED']);
const ALLOWED_QUOTE_TRANSITIONS = {
  DRAFT: new Set(['DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'SUPERSEDED']),
  SENT: new Set(['SENT', 'DRAFT', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'SUPERSEDED']),
  ACCEPTED: new Set(['ACCEPTED', 'SUPERSEDED']),
  DECLINED: new Set(['DECLINED', 'SENT', 'SUPERSEDED']),
  EXPIRED: new Set(['EXPIRED', 'SENT', 'SUPERSEDED']),
  SUPERSEDED: new Set(['SUPERSEDED']),
};

export const updateQuoteStatus = async (req, res, next) => {
  try {
    const { id } = req.params;
    const rawStatus = req.body?.status;
    if (!rawStatus || typeof rawStatus !== 'string') {
      throw ApiError.badRequest('status is required.');
    }
    const normalizedStatus = rawStatus.trim().toUpperCase();
    if (!ALLOWED_QUOTE_STATUSES.has(normalizedStatus)) {
      throw ApiError.badRequest(`Invalid quote status "${rawStatus}". Allowed: ${Array.from(ALLOWED_QUOTE_STATUSES).join(', ')}.`);
    }

    const rawId = String(id || '').trim();
    let quote = null;
    if (/^\d+$/.test(rawId)) {
      quote = await prisma.quote.findUnique({ where: { id: parseInt(rawId, 10) } });
    }
    if (!quote && rawId) {
      quote = await prisma.quote.findFirst({ where: { reference: rawId } });
    }

    if (!quote || quote.deletedAt) {
      throw ApiError.notFound(`Quotation not found with identifier: ${id}`);
    }

    const allowedNext = ALLOWED_QUOTE_TRANSITIONS[quote.status] || new Set([quote.status]);
    if (!allowedNext.has(normalizedStatus)) {
      throw ApiError.badRequest(`Invalid status transition from ${quote.status} to ${normalizedStatus}.`);
    }

    const updated = await prisma.quote.update({
      where: { id: quote.id },
      data: {
        status: normalizedStatus,
        sentAt: normalizedStatus === 'SENT' ? (quote.sentAt || new Date()) : quote.sentAt,
        sentById: normalizedStatus === 'SENT' ? (quote.sentById || req.user?.id || null) : quote.sentById,
        acceptedAt: normalizedStatus === 'ACCEPTED' ? (quote.acceptedAt || new Date()) : quote.acceptedAt,
      },
      include: { job: true, lead: true },
    });

    await prisma.auditLog.create({
      data: {
        action: 'QUOTE_STATUS_UPDATED',
        jobId: quote.jobId || null,
        userId: req.user?.id || null,
        details: JSON.stringify({
          quoteId: quote.id,
          reference: quote.reference,
          oldStatus: quote.status,
          newStatus: normalizedStatus,
        }),
      },
    }).catch(() => {});

    let emailSent = false;
    let emailError = null;
    if (normalizedStatus === 'ACCEPTED' && quote.status !== 'ACCEPTED') {
      try {
        const clientEmail = updated.lead?.clientEmail || updated.job?.clientEmail;
        if (clientEmail && clientEmail.includes('@')) {
          const emailRes = await sendQuoteAcceptedEmail({
            to: clientEmail,
            clientName: updated.lead?.clientName || updated.job?.clientName || 'Valued Client',
            quoteRef: updated.reference,
            surveyType: updated.job?.serviceType || updated.lead?.serviceType || 'RICS Level 2 Home Survey',
            propertyAddress: updated.job?.propertyAddress || updated.lead?.propertyAddress || 'Subject Property',
            totalAmount: updated.totalAmount,
          });
          emailSent = Boolean(emailRes?.success);
          emailError = emailRes?.error || null;
        }
      } catch (err) {
        console.error('[sendQuoteAcceptedEmail updateQuoteStatus] error:', err.message);
        emailError = err.message;
      }
    }

    return ApiResponse.success(res, { quote: updated, emailSent, emailError }, 'Quotation status updated');
  } catch (error) {
    next(error);
  }
};

export const resendQuoteProposal = async (req, res, next) => {
  try {
    const rawId = String(req.params.id || '').trim();
    let quote = null;
    if (/^\d+$/.test(rawId)) {
      quote = await prisma.quote.findUnique({
        where: { id: parseInt(rawId, 10) },
        include: { job: true, lead: { include: { sourceData: true } } },
      });
    }
    if (!quote && rawId) {
      quote = await prisma.quote.findFirst({
        where: { reference: rawId },
        include: { job: true, lead: { include: { sourceData: true } } },
      });
    }
    if (!quote || quote.deletedAt) {
      throw ApiError.notFound(`Quotation not found with identifier: ${rawId}`);
    }

    const to = quote.lead?.clientEmail || quote.job?.clientEmail;
    if (!to || !to.includes('@')) {
      throw ApiError.badRequest('No valid client email address found for this quotation.');
    }

    const emailRes = await sendStage2QuoteIssuedEmail({
      to,
      quote,
      clientName: quote.lead?.clientName || quote.job?.clientName || 'Client',
      propertyAddress: quote.job?.propertyAddress || quote.lead?.propertyAddress || '',
      postcode: quote.job?.postcode || quote.lead?.postcode || '',
      serviceType: quote.job?.serviceType || quote.lead?.serviceType || 'RICS Home Survey',
      discount: Number(quote.discount || 0),
      isExplicitResend: true,
      isLsdSource: quote.lead?.source === 'Local Surveyors Direct',
      lsdEstimate: quote.lead?.sourceData?.lsdEstimate ?? quote.lead?.sourceData?.lsdEstimate2 ?? null,
    });

    const sent = Boolean(emailRes?.sent);
    await prisma.quote.update({
      where: { id: quote.id },
      data: {
        status: quote.status === 'DRAFT' ? 'SENT' : quote.status,
        sentAt: new Date(),
        sentById: req.user?.id || quote.sentById || null,
      },
    });

    return ApiResponse.success(
      res,
      { quoteId: quote.id, reference: quote.reference, emailSent: sent, recipientEmail: to, emailError: emailRes?.error || null },
      sent
        ? `Quotation ${quote.reference} resent via HTML email to ${to}`
        : `Quotation resend attempted (${emailRes?.error || 'Email delivery failed'})`
    );
  } catch (error) {
    next(error);
  }
};

export const settleBacsPayment = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { bacsReference, amountPaid, amount, receivedDate, notes, forceMarkPaid } = req.body || {};
    const invoiceId = parseInt(id, 10);

    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: { job: true },
    });

    if (!invoice) {
      throw ApiError.notFound('Invoice record not found');
    }

    // Double-verify idempotency: if already PAID, return cleanly without duplicate Payment/AuditLog/emails
    if (invoice.status === 'PAID') {
      return ApiResponse.success(
        res,
        { invoice, alreadyPaid: true, emailSent: false },
        'Invoice is already settled and paid'
      );
    }

    const invoiceTotal = Number(invoice.total || 0);
    const rawReceived = amountPaid !== undefined ? amountPaid : amount;
    const received = rawReceived !== undefined && rawReceived !== null && rawReceived !== ''
      ? Number(rawReceived)
      : invoiceTotal;

    if (Number.isNaN(received) || received <= 0) {
      throw ApiError.badRequest('Received amount must be greater than 0');
    }

    const isPartial = received + 0.005 < invoiceTotal;
    const isOverpayment = received - 0.005 > invoiceTotal;
    const paymentStatus = isPartial ? 'PARTIAL' : isOverpayment ? 'OVERPAYMENT' : 'VERIFIED';
    const resolvedRef = bacsReference || invoice.bacsReference || `BACS-${Date.now()}`;
    const resolvedDate = receivedDate ? new Date(receivedDate) : new Date();

    const payment = await prisma.payment.create({
      data: {
        invoiceId: invoice.id,
        amount: received,
        date: resolvedDate,
        reference: resolvedRef,
        method: 'BACS_TRANSFER',
        recordedById: req.user?.id || null,
        status: paymentStatus,
        notes:
          notes ||
          (isPartial
            ? `Partial payment received (£${received.toFixed(2)} of £${invoiceTotal.toFixed(2)})`
            : isOverpayment
              ? `Overpayment received (£${received.toFixed(2)} vs £${invoiceTotal.toFixed(2)})`
              : null),
      },
    });

    if (isPartial && !forceMarkPaid) {
      await prisma.auditLog.create({
        data: {
          jobId: invoice.jobId,
          userId: req.user?.id || null,
          action: 'BACS_PARTIAL_PAYMENT',
          details: `Partial BACS payment £${received.toFixed(2)} of £${invoiceTotal.toFixed(2)} recorded (Ref: ${resolvedRef}). ${notes || ''}`,
        },
      });
      return ApiResponse.success(
        res,
        { invoice, payment, partialPayment: true },
        'Partial payment recorded; invoice remains awaiting remaining balance'
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      const invUpdated = await tx.invoice.update({
        where: { id: invoiceId },
        data: {
          status: 'PAID',
          paymentMethod: 'BACS_TRANSFER',
          bacsReference: resolvedRef,
          paidAt: resolvedDate,
        },
      });

      // Advance job to PAID atomically in same transaction (never depends on notifications)
      if (invoice.jobId) {
        await transitionJobStage({
          jobId: invoice.jobId,
          targetStage: 'PAID',
          userId: req.user?.id || null,
          allowSkipIfLower: true,
          reason: `BACS payment £${received.toFixed(2)} verified & settled by admin (Ref: ${resolvedRef}).`,
          tx,
        });
      }

      await tx.auditLog.create({
        data: {
          jobId: invoice.jobId,
          userId: req.user?.id || null,
          action: 'BACS_PAYMENT_SETTLED',
          details: `Reconciled £${received.toFixed(2)} BACS payment (${paymentStatus}). Ref: ${resolvedRef}${notes ? ` | Notes: ${notes}` : ''}`,
        },
      });

      return invUpdated;
    });

    // Dispatch Official VAT Receipt Email for BACS Settlement
    let emailSent = false;
    let emailError = null;
    try {
      const recipientEmail = invoice.clientEmail || invoice.job?.clientEmail;
      if (recipientEmail && recipientEmail.includes('@')) {
        const emailRes = await sendInvoiceReceiptEmail({
          to: recipientEmail,
          clientName: invoice.clientName || invoice.job?.clientName || 'Valued Client',
          invoiceRef: invoice.invoiceNumber,
          amount: invoice.total,
          paymentMethod: `BACS Direct Settlement (Ref: ${bacsReference || 'Bank Transfer'})`,
          propertyAddress: invoice.job?.propertyAddress || 'Subject Property',
        });
        emailSent = Boolean(emailRes?.success);
        emailError = emailRes?.error || null;
      }
    } catch (err) {
      console.error('[sendInvoiceReceiptEmail BACS] error:', err.message);
      emailError = err.message;
    }

    // In-App Notifications for Client & Admin
    await logActivity({
      jobId: invoice.jobId || null,
      type: 'PAYMENT_VERIFIED',
      actorType: req.user?.role || 'ADMIN',
      actorId: req.user?.id || null,
      summary: `Payment verified (£${received.toFixed(2)}) for ${invoice.invoiceNumber} by ${req.user?.name || req.user?.email || 'Admin'}`,
      dedupeKey: `payment-verified-${invoice.id}`,
      metadata: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, amount: received },
    }).catch(() => {});

    try {
      const recipientEmail = invoice.clientEmail || invoice.job?.clientEmail;
      let targetUser = null;
      if (recipientEmail) {
        targetUser = await prisma.user.findFirst({ where: { email: recipientEmail } });
      }
      const targetUserId = targetUser ? targetUser.id : invoice.job?.clientId;

      // Customer notification: "Payment received. Next: choose your inspection date" link /customer/my-bookings
      if (targetUserId) {
        await prisma.notification.create({
          data: {
            userId: targetUserId,
            role: 'CUSTOMER',
            title: 'Payment Received',
            desc: 'Payment received. Next: choose your inspection date',
            type: 'PAYMENT',
            amount: `£${parseFloat(invoice.total || 0).toFixed(2)}`,
            link: '/customer/my-bookings',
          },
        });
      }

      // Deduplicated Admin notification
      if (invoice.jobId) {
        const existingAdminNotif = await prisma.notification.findFirst({
          where: {
            role: 'ADMIN',
            type: 'READY_TO_BOOK',
            link: `/admin/jobs/${invoice.jobId}`,
          },
        });

        if (!existingAdminNotif) {
          const clientName = invoice.clientName || invoice.job?.clientName || 'Client';
          const property = invoice.job?.propertyAddress || 'Subject Property';
          const amount = parseFloat(invoice.total || 0).toFixed(2);

          await notifyAdmins('PAYMENT', {
            customerName: clientName,
            jobReference: invoice.job?.reference || invoice.invoiceNumber,
            amount: `£${amount}`,
            title: `Payment Received - Ready to Book (£${amount})`,
            summary: `Payment received, ${clientName}, ${property}, £${amount}. Assign surveyor and book inspection.`,
            link: `/admin/jobs/${invoice.jobId}`,
          }, { skipEmail: true });
        }
      }
    } catch (nErr) {
      console.error('[BACS notification error]:', nErr.message);
      if (invoice.jobId) {
        await prisma.auditLog.create({
          data: {
            jobId: invoice.jobId,
            userId: req.user?.id || null,
            action: 'NOTIFICATION_DISPATCH_FAILED',
            details: `Failed to create notification on BACS settlement: ${nErr.message}`,
          },
        }).catch((ae) => console.error('[AuditLog fallback error]:', ae.message));
      }
    }

    return ApiResponse.success(res, { invoice: updated, payment, emailSent, emailError }, 'BACS payment confirmed and reconciled');
  } catch (error) {
    next(error);
  }
};

export const recordUnmatchedPayment = async (req, res, next) => {
  try {
    const { amount, receivedDate, reference, notes } = req.body || {};
    const parsedAmount = Number(amount);
    if (Number.isNaN(parsedAmount) || parsedAmount <= 0) {
      throw ApiError.badRequest('A valid positive payment amount is required');
    }

    const payment = await prisma.payment.create({
      data: {
        invoiceId: null,
        amount: parsedAmount,
        date: receivedDate ? new Date(receivedDate) : new Date(),
        reference: reference || null,
        method: 'BACS_TRANSFER',
        recordedById: req.user?.id || null,
        status: 'UNMATCHED',
        notes: notes || 'Unmatched bank transfer awaiting invoice allocation.',
      },
    });

    await prisma.auditLog.create({
      data: {
        userId: req.user?.id || null,
        action: 'UNMATCHED_PAYMENT_RECORDED',
        details: `Recorded unmatched BACS payment of £${parsedAmount.toFixed(2)} (Ref: ${reference || 'None'}).`,
      },
    });

    return ApiResponse.created(res, { payment }, 'Unmatched payment recorded');
  } catch (error) {
    next(error);
  }
};

export const getOutstandingInvoices = async (req, res, next) => {
  try {
    const invoices = await prisma.invoice.findMany({
      where: { status: { in: ['PENDING', 'CLAIMED'] } },
      include: {
        job: { select: { id: true, reference: true, propertyAddress: true, stage: true } },
        payments: { orderBy: { createdAt: 'desc' } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return ApiResponse.success(res, { invoices, total: invoices.length });
  } catch (error) {
    next(error);
  }
};

export const sendOutstandingReminders = async (req, res, next) => {
  try {
    const maxReminders = Math.max(1, parseInt(req.body?.maxReminders ?? 3, 10) || 3);
    const invoices = await prisma.invoice.findMany({
      where: {
        status: { in: ['PENDING', 'CLAIMED'] },
      },
      include: { job: { select: { reference: true, propertyAddress: true } } },
    });

    let sentCount = 0;
    let skippedMaxReached = 0;

    for (const inv of invoices) {
      if ((inv.reminderCount || 0) >= maxReminders) {
        skippedMaxReached++;
        continue;
      }
      await prisma.invoice.update({
        where: { id: inv.id },
        data: {
          reminderCount: { increment: 1 },
          lastReminderAt: new Date(),
        },
      });
      await prisma.auditLog.create({
        data: {
          jobId: inv.jobId,
          userId: req.user?.id || null,
          action: 'PAYMENT_REMINDER_SENT',
          details: `Payment reminder #${(inv.reminderCount || 0) + 1} logged for ${inv.invoiceNumber} (£${Number(inv.total).toFixed(2)}).`,
        },
      }).catch(() => {});
      sentCount++;
    }

    return ApiResponse.success(
      res,
      { sentCount, skippedMaxReached, maxReminders },
      `Processed ${sentCount} payment reminder(s)`
    );
  } catch (error) {
    next(error);
  }
};

export const softDeleteQuote = async (req, res, next) => {
  try {
    const quoteId = parseInt(req.params.id, 10);
    if (Number.isNaN(quoteId)) {
      throw ApiError.badRequest('Invalid quote ID');
    }

    const quote = await prisma.quote.findUnique({
      where: { id: quoteId },
      include: {
        job: {
          include: {
            invoices: { select: { id: true } },
            terms: { select: { id: true, signed: true } },
          },
        },
        lead: true,
      },
    });

    if (!quote || quote.deletedAt) {
      throw ApiError.notFound('Quotation not found');
    }

    if (quote.status === 'ACCEPTED') {
      throw ApiError.conflict(
        'Cannot delete an ACCEPTED quotation. Use Cancel/Supersede instead.'
      );
    }

    if (quote.job?.invoices?.length > 0) {
      throw ApiError.conflict(
        'Cannot delete quotation because an invoice is linked to this job. Use Cancel/Supersede instead.'
      );
    }

    if (quote.job?.terms?.some((t) => t.signed)) {
      throw ApiError.conflict(
        'Cannot delete quotation because Terms of Engagement have already been signed. Use Cancel/Supersede instead.'
      );
    }

    await prisma.quote.delete({
      where: { id: quote.id },
    });

    if (quote.leadId) {
      const remainingActiveQuotes = await prisma.quote.count({
        where: {
          leadId: quote.leadId,
          deletedAt: null,
          status: { in: ['SENT', 'ACCEPTED'] },
        },
      });
      if (remainingActiveQuotes === 0 && quote.lead?.status === 'QUOTE_SENT') {
        await prisma.lead.update({
          where: { id: quote.leadId },
          data: { status: 'CONTACTED' },
        });
      }
    }

    await prisma.auditLog.create({
      data: {
        jobId: quote.jobId || null,
        userId: req.user?.id || null,
        action: 'QUOTE_HARD_DELETED',
        details: `Admin ${req.user?.name || 'Admin'} permanently deleted quotation ${quote.reference}.`,
      },
    });

    return ApiResponse.success(
      res,
      { quoteId: quote.id, hardDeleted: true },
      'Quotation permanently deleted'
    );
  } catch (error) {
    next(error);
  }
};

export const restoreQuote = async (req, res, next) => {
  try {
    const quoteId = parseInt(req.params.id, 10);
    if (Number.isNaN(quoteId)) {
      throw ApiError.badRequest('Invalid quote ID');
    }

    const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
    if (!quote || !quote.deletedAt) {
      throw ApiError.notFound('Deleted quotation not found');
    }

    const restored = await prisma.quote.update({
      where: { id: quote.id },
      data: { deletedAt: null, deletedById: null },
    });

    await prisma.auditLog.create({
      data: {
        jobId: quote.jobId || null,
        userId: req.user?.id || null,
        action: 'QUOTE_RESTORED',
        details: `Admin ${req.user?.name || 'Admin'} restored quotation ${quote.reference}.`,
      },
    });

    return ApiResponse.success(res, { quote: restored }, 'Quotation restored');
  } catch (error) {
    next(error);
  }
};

