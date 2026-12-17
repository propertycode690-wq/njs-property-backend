import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/ApiError.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { sendQuoteAcceptedEmail } from '../../services/emailService.js';
import { notifyAdmins } from '../../services/adminNotificationService.js';
import { generateJobReference, generateTermReference, generateInvoiceNumber } from '../../utils/references.js';
import { CUSTOMER_JOB_SELECT, toCustomerQuoteDTO } from '../../utils/dto.js';
import { renderTermsFromTemplate } from '../../services/termsTemplateService.js';
import { logActivity, recordQuoteView } from '../../services/activityService.js';

/**
 * Customer Menu 2: My Quotations (/customer/quotations)
 */
export const getCustomerQuotations = async (req, res, next) => {
  try {
    const userEmail = (req.user?.email || '').toLowerCase().trim();
    const userId = req.user?.id;
    const userName = req.user?.name || 'Valued Client';

    // 1. Fetch live quotes from prisma.quote (strictly scoped by job.clientId, or verified ACTIVE email for unlinked leads)
    const isVerifiedCustomer = req.user?.status === 'ACTIVE' && Boolean(userEmail);
    const quotes = await prisma.quote.findMany({
      where: {
        deletedAt: null,
        status: { in: ['SENT', 'ACCEPTED'] },
        OR: [
          ...(userId ? [{ job: { clientId: userId } }] : []),
          ...(isVerifiedCustomer ? [{ jobId: null, lead: { clientEmail: userEmail } }] : []),
        ],
      },
      include: {
        job: { select: CUSTOMER_JOB_SELECT },
        lead: {
          select: {
            id: true,
            reference: true,
            clientName: true,
            clientEmail: true,
            propertyAddress: true,
            postcode: true,
            serviceType: true,
            propertyType: true,
            status: true,
            createdAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // P50: Record quote view (first/last view) for SENT quotes opened in customer portal
    for (const q of quotes) {
      if (q.status === 'SENT') {
        await recordQuoteView({
          quoteId: q.id,
          leadId: q.leadId,
          jobId: q.jobId,
          actorType: 'CUSTOMER',
          actorId: userId || null,
          source: 'PORTAL',
        }).catch(() => {});
      }
    }

    const mappedQuotes = quotes.map((q) => {
      let inclusionsObj = {};
      try {
        if (q.inclusions) {
          inclusionsObj = typeof q.inclusions === 'string' ? JSON.parse(q.inclusions) : q.inclusions;
        }
      } catch {
        // Harmless JSON parse fallback: inclusions may be plain text, invalid JSON or null
        inclusionsObj = {};
      }

      const property =
        q.job?.propertyAddress ||
        q.lead?.propertyAddress ||
        inclusionsObj.property ||
        inclusionsObj.propertyAddress ||
        'Subject Property';
      const surveyType =
        q.job?.serviceType ||
        q.lead?.serviceType ||
        inclusionsObj.surveyType ||
        inclusionsObj.serviceName ||
        'RICS Level 2 Home Survey';
      const client =
        q.job?.clientName ||
        q.lead?.clientName ||
        inclusionsObj.client ||
        inclusionsObj.clientName ||
        req.user?.name ||
        'Valued Client';
      const clientEmail =
        q.job?.clientEmail ||
        q.lead?.clientEmail ||
        inclusionsObj.clientEmail ||
        userEmail;

      const rawBase = q.baseFee ? Number(q.baseFee) : null;
      const rawTotal = q.totalAmount ? Number(q.totalAmount) : null;
      const hasFee = (rawBase !== null && rawBase > 0) || (rawTotal !== null && rawTotal > 0);
      const baseFee = hasFee ? (rawBase || Math.round((rawTotal / 1.2) * 100) / 100) : null;
      const vatAmount = hasFee ? (q.vatAmount ? Number(q.vatAmount) : Math.round(((rawTotal || (baseFee * 1.2)) - baseFee) * 100) / 100) : null;
      const totalAmount = hasFee ? (rawTotal || Math.round((baseFee + vatAmount) * 100) / 100) : null;

      return {
        id: q.id,
        numericId: q.id,
        reference: q.reference || `QUO-2026-${q.id}`,
        jobId: q.job?.reference || (q.jobId ? `JOB-${q.jobId}` : `JOB-2026-${q.id}`),
        property,
        surveyType,
        client,
        clientEmail,
        hasFee,
        baseFee,
        vatAmount,
        totalAmount,
        net: hasFee ? `£${baseFee.toFixed(2)}` : 'Pending Estimation',
        vat: hasFee ? `£${vatAmount.toFixed(2)}` : '—',
        total: hasFee ? `£${totalAmount.toFixed(2)}` : 'Pending Quotation',
        status: q.status === 'ACCEPTED' ? 'Quotation Accepted' : hasFee ? 'Open Proposal' : 'Under Review by NJS Practice',
        isAccepted: q.status === 'ACCEPTED',
        date: q.createdAt ? new Date(q.createdAt).toLocaleDateString('en-GB') : new Date().toLocaleDateString('en-GB'),
        validUntil: q.validUntil ? `Valid until ${new Date(q.validUntil).toLocaleDateString('en-GB')}` : hasFee ? '14 Days Remaining' : 'Pending Fee Review',
        rawQuote: toCustomerQuoteDTO(q),
      };
    });

    return ApiResponse.success(res, { quotes: mappedQuotes, total: mappedQuotes.length });
  } catch (error) {
    next(error);
  }
};

export const acceptCustomerQuotation = async (req, res, next) => {
  try {
    const rawId = String(req.params.id || '').trim();
    const userEmail = (req.user?.email || '').toLowerCase().trim();
    const userId = req.user?.id;
    const userName = req.user?.name || 'Valued Client';

    const isVerifiedCustomer = req.user?.status === 'ACTIVE' && Boolean(userEmail);

    // 1. Strict lookup by exact database id OR exact reference first
    let quote = null;
    if (/^\d+$/.test(rawId)) {
      quote = await prisma.quote.findUnique({
        where: { id: parseInt(rawId, 10) },
        include: { job: true, lead: true },
      });
    }
    if (!quote && rawId) {
      quote = await prisma.quote.findUnique({
        where: { reference: rawId },
        include: { job: true, lead: true },
      });
    }

    // Safe fallback for synthetic QUO-NJS-* / QUO-JOB-* references scoped strictly to owner
    if (!quote && /^QUO-/i.test(rawId)) {
      const strippedRef = rawId.replace(/^QUO-/i, '').trim();
      if (strippedRef) {
        const ownershipFilter = [];
        if (userId) ownershipFilter.push({ job: { clientId: userId } });
        if (isVerifiedCustomer && userEmail) ownershipFilter.push({ lead: { clientEmail: userEmail } });
        if (req.user?.role === 'ADMIN') ownershipFilter.push({ id: { gt: 0 } });

        if (ownershipFilter.length > 0) {
          quote = await prisma.quote.findFirst({
            where: {
              deletedAt: null,
              AND: [
                {
                  OR: [
                    { job: { reference: strippedRef } },
                    { lead: { reference: strippedRef } },
                  ],
                },
                { OR: ownershipFilter },
              ],
            },
            include: { job: true, lead: true },
            orderBy: { createdAt: 'desc' },
          });
        }
      }
    }

    // 2. Ownership check: strict clientId match (or verified ACTIVE email on unlinked lead)
    // Another customer's quote returns the exact same 404 as a nonexistent quote.
    const isOwner = Boolean(
      quote &&
        !quote.deletedAt &&
        ((userId && quote.job?.clientId === userId) ||
          (isVerifiedCustomer && !quote.jobId && quote.lead?.clientEmail?.toLowerCase() === userEmail) ||
          req.user?.role === 'ADMIN')
    );

    if (!quote || quote.deletedAt || !isOwner) {
      throw ApiError.notFound('Quotation not found.');
    }

    // 3. Status validity & idempotency
    if (quote.status === 'SUPERSEDED' || quote.status === 'EXPIRED' || quote.status === 'DECLINED') {
      throw ApiError.badRequest(`This quotation is no longer valid (status: ${quote.status}).`);
    }

    if (quote.status === 'ACCEPTED') {
      return ApiResponse.success(
        res,
        {
          id: quote.id,
          quoteId: quote.id,
          reference: quote.reference,
          jobId: quote.jobId,
          status: 'ACCEPTED',
          alreadyAccepted: true,
        },
        'Quotation already accepted.'
      );
    }

    const leadTargetId = quote.leadId || quote.job?.leadId;
    const clientName = req.user?.name || quote.job?.clientName || quote.lead?.clientName || userName || 'Valued Client';
    const recipientEmail = userEmail || req.user?.email || quote.job?.clientEmail || quote.lead?.clientEmail;
    const clientPhone = quote.job?.clientPhone || quote.lead?.clientPhone || null;
    const bodyAddress = String(req.body?.propertyAddress || '').trim();
    const bodyPostcode = String(req.body?.postcode || '').trim().toUpperCase();
    const propertyAddress = bodyAddress || quote.job?.propertyAddress || quote.lead?.propertyAddress || '';
    const rawPostcode = bodyPostcode || quote.job?.postcode || quote.lead?.postcode || '';
    const postcode = rawPostcode && rawPostcode !== 'N/A' ? rawPostcode : '';
    const serviceType = quote.job?.serviceType || quote.lead?.serviceType || 'RICS Level 2 Home Survey (Homebuyer)';
    const totalFee = Number(quote.totalAmount || 0);

    if (!propertyAddress || propertyAddress === 'Subject Property' || !postcode) {
      throw ApiError.badRequest('Property address and postcode are required to accept this quotation.');
    }

    if (!totalFee || totalFee <= 0) {
      throw ApiError.badRequest('Quote fee not found for this job. Cannot accept quotation without valid fee.');
    }

    const baseFee = Number(quote.baseFee || Math.round((totalFee / 1.2) * 100) / 100);
    const vatFee = Number(quote.vatAmount || Math.round((totalFee - baseFee) * 100) / 100);

    // 4. Atomic transaction across Quote, Lead, Job, Term, and Invoice
    const transactionResult = await prisma.$transaction(async (tx) => {
      // Advance quote status
      const updatedQuote = await tx.quote.update({
        where: { id: quote.id },
        data: {
          status: 'ACCEPTED',
          acceptedAt: new Date(),
        },
      });

      // Advance lead status to CONVERTED and persist customer-supplied address/postcode if provided
      if (leadTargetId) {
        await tx.lead.update({
          where: { id: leadTargetId },
          data: {
            status: 'CONVERTED',
            ...(bodyAddress ? { propertyAddress: bodyAddress } : {}),
            ...(bodyPostcode ? { postcode: bodyPostcode } : {}),
          },
        });
      }

      // Ensure Job record exists and is set to QUOTE_ACCEPTED
      let activeJobId = quote.jobId || quote.job?.id || null;
      if (!activeJobId && leadTargetId) {
        const existingLeadJob = await tx.job.findFirst({
          where: { leadId: leadTargetId },
          orderBy: { createdAt: 'desc' },
          select: { id: true },
        });
        if (existingLeadJob) {
          activeJobId = existingLeadJob.id;
          await tx.quote.update({
            where: { id: quote.id },
            data: { jobId: activeJobId },
          });
        }
      }

      if (!activeJobId) {
        const jobRef = quote.lead?.reference
          ? (quote.lead.reference.startsWith('NJS-') ? quote.lead.reference.replace('NJS-', 'JOB-') : `JOB-${quote.lead.reference}`)
          : await generateJobReference(tx);

        const newJob = await tx.job.create({
          data: {
            reference: jobRef,
            clientName,
            clientEmail: recipientEmail,
            clientPhone,
            clientId: userId || null,
            propertyAddress,
            postcode,
            serviceType,
            stage: 'QUOTE_ACCEPTED',
            leadId: leadTargetId || null,
          },
        });
        activeJobId = newJob.id;

        await tx.quote.update({
          where: { id: quote.id },
          data: { jobId: activeJobId },
        });
      } else {
        await tx.job.update({
          where: { id: activeJobId },
          data: {
            stage: 'QUOTE_ACCEPTED',
            serviceType,
            propertyAddress,
            postcode,
            clientName,
            clientEmail: recipientEmail,
            clientPhone,
            ...(!quote.job?.clientId && userId ? { clientId: userId } : {}),
          },
        });
      }

      // Check existing Invoice status before deciding whether to reset/override Term & Invoice
      const existingInvoice = await tx.invoice.findFirst({ where: { jobId: activeJobId } });
      const isAlreadyPaid = existingInvoice?.status === 'PAID';

      // Ensure Term record exists and reflects the newly accepted quote (rendered server-side from verbatim client template)
      const existingTerm = await tx.term.findFirst({ where: { jobId: activeJobId } });
      const renderedTerms = await renderTermsFromTemplate({
        serviceType,
        job: {
          reference: quote.job?.reference || `JOB-2026-${activeJobId}`,
          clientName,
          clientEmail: recipientEmail,
          clientPhone,
          propertyAddress,
          postcode,
          serviceType,
        },
        quote,
      });

      if (!existingTerm) {
        await tx.term.create({
          data: {
            reference: await generateTermReference(tx),
            jobId: activeJobId,
            clientName,
            clientEmail: recipientEmail,
            documentTitle: renderedTerms.documentTitle,
            templateId: renderedTerms.templateId,
            templateVersion: renderedTerms.templateVersion,
            content: renderedTerms.renderedContent,
            signed: false,
          },
        });
      } else if (!isAlreadyPaid) {
        await tx.term.update({
          where: { id: existingTerm.id },
          data: {
            clientName,
            clientEmail: recipientEmail,
            documentTitle: renderedTerms.documentTitle,
            templateId: renderedTerms.templateId,
            templateVersion: renderedTerms.templateVersion,
            content: renderedTerms.renderedContent,
            signed: false,
            signedAt: null,
            signatureData: null,
          },
        });
      }

      // Ensure Invoice record exists and reflects the accepted quote amount (override PENDING / BACS_CLAIMED / FAILED)
      if (!existingInvoice) {
        await tx.invoice.create({
          data: {
            invoiceNumber: await generateInvoiceNumber(tx),
            jobId: activeJobId,
            clientName,
            clientEmail: recipientEmail,
            subtotal: baseFee,
            vatAmount: vatFee,
            total: totalFee,
            status: 'PENDING',
            requestedAt: new Date(),
          },
        });
      } else if (!isAlreadyPaid) {
        await tx.invoice.update({
          where: { id: existingInvoice.id },
          data: {
            clientName,
            clientEmail: recipientEmail,
            subtotal: baseFee,
            vatAmount: vatFee,
            total: totalFee,
            status: 'PENDING',
            requestedAt: new Date(),
          },
        });
      }

      return { jobId: activeJobId, quote: updatedQuote };
    }, { maxWait: 10000, timeout: 25000 });

    const activeJobId = transactionResult.jobId;

    // 5. Dispatch Quotation Acceptance Email ONLY when combine_accept_and_sign_email is disabled
    const quoteRef = quote.reference;
    const totalAmountStr = totalFee.toFixed(2);
    const combineSetting = await prisma.systemSetting
      .findUnique({ where: { key: 'combine_accept_and_sign_email' } })
      .catch(() => null);
    const combineAcceptAndSign = combineSetting
      ? !['false', '0', 'off', 'no'].includes(String(combineSetting.value).trim().toLowerCase())
      : true;

    let emailSent = false;
    let emailError = null;
    if (!combineAcceptAndSign && recipientEmail && recipientEmail.includes('@')) {
      try {
        const emailRes = await sendQuoteAcceptedEmail({
          to: recipientEmail,
          clientName,
          quoteRef,
          surveyType: serviceType,
          propertyAddress,
          totalAmount: totalAmountStr,
        });
        emailSent = Boolean(emailRes?.success);
        emailError = emailRes?.error || null;
      } catch (e) {
        console.error('[sendQuoteAcceptedEmail] error:', e.message);
        emailError = e.message;
      }
    }

    // 6. In-App Notifications for Customer & Admin
    if (userId) {
      await prisma.notification.create({
        data: {
          userId,
          role: 'CUSTOMER',
          title: `✓ Quotation Accepted (${quoteRef})`,
          desc: `You accepted your quotation for ${propertyAddress}. Please review and execute your RICS Terms of Engagement.`,
          type: 'terms',
          link: '/customer/terms-to-sign',
        },
      }).catch(async (err) => {
        console.error('[Customer Quote Accepted Notification error]:', err.message);
      });
    }

    await notifyAdmins('QUOTE_ACCEPTED', {
      customerName: clientName,
      customerEmail: recipientEmail || undefined,
      jobId: activeJobId,
      leadId: quote.leadId || null,
      jobReference: quote.job?.reference || quoteRef,
      amount: `£${totalAmountStr}`,
      summary: `Client accepted quotation ${quoteRef} for ${propertyAddress}. Next: send Terms of Engagement.`,
      link: (() => {
        const qs = new URLSearchParams();
        if (recipientEmail) qs.set('email', recipientEmail);
        if (activeJobId) qs.set('jobId', String(activeJobId));
        if (quote.leadId) qs.set('leadId', String(quote.leadId));
        qs.set('tab', 'quotes');
        const query = qs.toString();
        return query ? `/admin/client-file?${query}` : '/admin/quotes';
      })(),
    }, { skipEmail: !combineAcceptAndSign }).catch((err) => {
      console.error('[Admin Quote Accepted Notification error]:', err.message);
    });

    await logActivity({
      jobId: activeJobId,
      leadId: quote.leadId || null,
      type: 'QUOTE_ACCEPTED',
      actorType: 'CUSTOMER',
      actorId: userId || null,
      summary: `Customer accepted quotation ${quoteRef}`,
      dedupeKey: `quote-accepted-${quote.id}`,
      metadata: { quoteId: quote.id, reference: quoteRef },
    }).catch(() => {});

    return ApiResponse.success(
      res,
      { id: quote.id, quoteId: quote.id, reference: quote.reference, jobId: activeJobId, status: 'ACCEPTED', emailSent, emailError },
      'Quotation accepted successfully. Please proceed to payment or terms.'
    );
  } catch (error) {
    next(error);
  }
};
