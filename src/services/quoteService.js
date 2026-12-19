import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { getCompanyConfig } from '../config/companyConfig.js';
import { logActivity } from './activityService.js';
import { sendPortalActivationEmail } from './emailService.js';
import { sendStage2QuoteIssuedEmail } from './twoStageEmailService.js';
import { ensureCustomerUser, generateActivationToken } from './customerUserService.js';
import { generateQuoteReference, generateLeadReference } from '../utils/references.js';
import { formatClientPartyLabel } from '../utils/clientParty.js';

/**
 * Single source of truth for issuing quotations in the system.
 * Atomic transaction supersedes previous active quotes, sets safe sequential reference,
 * updates lead status/estimatedValue, dispatches emails and deduplicated notifications.
 */
export const issueQuote = async ({
  leadId,
  jobId,
  baseFee,
  discount = 0,
  serviceType,
  inclusions,
  validUntil: customValidUntil,
  issuedBy,
  clientEmail: fallbackEmail,
  clientName: fallbackName,
  clientPhone: fallbackPhone,
  propertyAddress: fallbackAddress,
}) => {
  const rawLeadId = leadId !== undefined && leadId !== null ? String(leadId).trim() : '';
  const rawJobId = jobId !== undefined && jobId !== null ? String(jobId).trim() : '';
  const cleanFallbackEmail = fallbackEmail ? String(fallbackEmail).toLowerCase().trim() : '';

  if (!rawLeadId && !rawJobId && !cleanFallbackEmail) {
    throw ApiError.badRequest('Quote must be linked to a valid leadId, jobId, or client email.');
  }

  // 1. Fetch Lead or Job by numeric ID, prefixed ID (LEAD-123 / JOB-123), reference string, or email fallback
  let lead = null;
  let job = null;

  if (rawLeadId) {
    const strippedLeadNum = rawLeadId.replace(/^(?:LEAD-|lead_)/i, '');
    const numLeadId = /^\d+$/.test(strippedLeadNum) ? parseInt(strippedLeadNum, 10) : null;
    lead = numLeadId
      ? await prisma.lead.findUnique({
          where: { id: numLeadId },
          include: { jobs: { select: { id: true, stage: true, cancelled: true }, orderBy: { createdAt: 'desc' }, take: 1 } },
        })
      : await prisma.lead.findUnique({
          where: { reference: rawLeadId },
          include: { jobs: { select: { id: true, stage: true, cancelled: true }, orderBy: { createdAt: 'desc' }, take: 1 } },
        });
    if (!lead && !rawJobId) {
      job = await prisma.job.findUnique({ where: { reference: rawLeadId } });
    }
  }
  if (rawJobId) {
    const strippedJobNum = rawJobId.replace(/^JOB-/i, '');
    const numJobId = /^\d+$/.test(strippedJobNum) ? parseInt(strippedJobNum, 10) : null;
    job = numJobId
      ? await prisma.job.findUnique({ where: { id: numJobId } })
      : await prisma.job.findUnique({ where: { reference: rawJobId } });
  }

  // Never attach a brand-new quote onto an already COMPLETE or cancelled job/lead — start a separate Lead instead
  const linkedLeadJob = lead?.jobs?.[0] || null;
  const isCompletedOrCancelledTarget =
    (job && (job.stage === 'COMPLETE' || job.cancelled)) ||
    (linkedLeadJob && (linkedLeadJob.stage === 'COMPLETE' || linkedLeadJob.cancelled));

  let resolvedFallbackEmail = cleanFallbackEmail;
  let resolvedFallbackName = fallbackName;
  let resolvedFallbackPhone = fallbackPhone;
  let resolvedFallbackAddress = fallbackAddress;

  if (isCompletedOrCancelledTarget) {
    resolvedFallbackEmail = (cleanFallbackEmail || lead?.clientEmail || job?.clientEmail || '').toLowerCase().trim();
    resolvedFallbackName = fallbackName || lead?.clientName || job?.clientName || '';
    resolvedFallbackPhone = fallbackPhone || lead?.clientPhone || job?.clientPhone || '';
    resolvedFallbackAddress = fallbackAddress || lead?.propertyAddress || job?.propertyAddress || '';
    lead = null;
    job = null;
  }

  if (!lead && !job && resolvedFallbackEmail && resolvedFallbackEmail.includes('@')) {
    lead = await prisma.lead.findFirst({
      where: {
        clientEmail: resolvedFallbackEmail,
        status: { notIn: ['CONVERTED', 'LOST'] },
        jobs: { none: {} },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!lead) {
      const contact = await prisma.contact.findFirst({
        where: { email: resolvedFallbackEmail },
        orderBy: { updatedAt: 'desc' },
      });
      const resolvedName = (resolvedFallbackName || contact?.name || resolvedFallbackEmail.split('@')[0] || 'Valued Client').trim();
      const resolvedPhone = (resolvedFallbackPhone || contact?.phone || '').trim() || null;
      const resolvedAddress = (resolvedFallbackAddress || 'Subject Property').trim();
      const leadRef = await generateLeadReference('NJS');
      lead = await prisma.lead.create({
        data: {
          reference: leadRef,
          clientName: resolvedName,
          clientEmail: resolvedFallbackEmail,
          clientPhone: resolvedPhone,
          propertyAddress: resolvedAddress,
          postcode: 'N/A',
          serviceType: (serviceType || 'RICS Level 2 Home Survey').trim(),
          source: 'Direct',
          status: 'NEW',
        },
      });
    }
  }

  const parsedLeadId = lead?.id || null;
  const parsedJobId = job?.id || null;

  if (!lead && !job) {
    throw ApiError.notFound(
      'Could not find the lead or job in the database. Please refresh the page and ensure the client has a valid email address.'
    );
  }

  // Extract client and property information, preferring explicit edits from the quotation modal when provided
  const cleanOverrideName = fallbackName ? String(fallbackName).trim() : '';
  const cleanOverridePhone = fallbackPhone ? String(fallbackPhone).trim() : '';
  const cleanOverrideAddress = fallbackAddress ? String(fallbackAddress).trim() : '';
  const cleanOverrideEmail = cleanFallbackEmail && cleanFallbackEmail.includes('@') ? cleanFallbackEmail : '';

  const clientName = (cleanOverrideName || lead?.clientName || job?.clientName || 'Valued Client').trim();
  const clientEmail = (cleanOverrideEmail || lead?.clientEmail || job?.clientEmail || '').toLowerCase().trim();
  const propertyAddress = (cleanOverrideAddress || lead?.propertyAddress || job?.propertyAddress || 'Subject Property').trim();
  const targetSurveyType = (serviceType || lead?.serviceType || job?.serviceType || 'RICS Level 2 Home Survey').trim();

  if (!clientEmail || !clientEmail.includes('@')) {
    throw ApiError.badRequest('A valid client email address is required to issue a quotation.');
  }

  // Persist amended client/property details back to Lead/Job when changed in the quotation form
  if (lead) {
    const leadPatch = {};
    if (cleanOverrideName && cleanOverrideName !== lead.clientName) leadPatch.clientName = cleanOverrideName;
    if (cleanOverridePhone && cleanOverridePhone !== lead.clientPhone) leadPatch.clientPhone = cleanOverridePhone;
    if (cleanOverrideEmail && cleanOverrideEmail !== (lead.clientEmail || '').toLowerCase()) leadPatch.clientEmail = cleanOverrideEmail;
    if (cleanOverrideAddress && cleanOverrideAddress !== lead.propertyAddress) leadPatch.propertyAddress = cleanOverrideAddress;
    if (Object.keys(leadPatch).length > 0) {
      lead = await prisma.lead.update({ where: { id: lead.id }, data: leadPatch });
    }
  }
  if (job) {
    const jobPatch = {};
    if (cleanOverrideName && cleanOverrideName !== job.clientName) jobPatch.clientName = cleanOverrideName;
    if (cleanOverridePhone && cleanOverridePhone !== job.clientPhone) jobPatch.clientPhone = cleanOverridePhone;
    if (cleanOverrideEmail && cleanOverrideEmail !== (job.clientEmail || '').toLowerCase()) jobPatch.clientEmail = cleanOverrideEmail;
    if (cleanOverrideAddress && cleanOverrideAddress !== job.propertyAddress) jobPatch.propertyAddress = cleanOverrideAddress;
    if (Object.keys(jobPatch).length > 0) {
      job = await prisma.job.update({ where: { id: job.id }, data: jobPatch });
    }
  }

  // 2. VAT status guard + Financial calculation
  const company = await getCompanyConfig();
  if (!company.vatConfirmed) {
    throw ApiError.badRequest(
      'VAT status not confirmed. Please confirm VAT status (REGISTERED or NOT_REGISTERED) in Admin Settings before sending quotes.'
    );
  }
  if (company.vatStatus === 'REGISTERED' && !company.vatNumber) {
    throw ApiError.badRequest(
      'VAT number is required when VAT status is REGISTERED. Please update Admin Settings before sending quotes.'
    );
  }

  const parsedBaseFee = parseFloat(baseFee);
  if (isNaN(parsedBaseFee) || parsedBaseFee <= 0) {
    throw ApiError.badRequest('Valid positive quote base fee is required.');
  }

  const parsedDiscount = parseFloat(discount || 0);
  const netFee = Math.max(0, Math.round((parsedBaseFee - parsedDiscount) * 100) / 100);
  const vatRate = company.vatStatus === 'REGISTERED' ? 0.20 : 0;
  const vatAmount = Math.round(netFee * vatRate * 100) / 100;
  const totalAmount = Math.round((netFee + vatAmount) * 100) / 100;
  const validUntilDate = customValidUntil
    ? new Date(customValidUntil)
    : new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);

  // 2.5 Idempotency guard: prevent duplicate quote/email/notification if identical quote was just issued within 30s
  const recentCutoff = new Date(Date.now() - 30 * 1000);
  const duplicateRecentQuote = await prisma.quote.findFirst({
    where: {
      status: 'SENT',
      baseFee: parsedBaseFee,
      totalAmount,
      createdAt: { gte: recentCutoff },
      OR: [
        ...(parsedLeadId ? [{ leadId: parsedLeadId }] : []),
        ...(parsedJobId ? [{ jobId: parsedJobId }] : []),
      ],
    },
    orderBy: { createdAt: 'desc' },
  });

  if (duplicateRecentQuote) {
    return {
      quote: duplicateRecentQuote,
      emailSent: true,
      emailError: null,
      deduplicated: true,
    };
  }

  // 3. Safe sequential reference generation via centralised references.js
  const cleanReference = await generateQuoteReference();

  // 4. Atomic Transaction: Supersede active quotes, create new quote, update lead/job
  const supersedeWhere = {
    status: { in: ['DRAFT', 'SENT'] },
    OR: [
      ...(parsedLeadId ? [{ leadId: parsedLeadId }] : []),
      ...(parsedJobId ? [{ jobId: parsedJobId }] : []),
    ],
  };

  const parsedSentById =
    Number.isInteger(issuedBy) && issuedBy > 0
      ? issuedBy
      : typeof issuedBy === 'string' && /^\d+$/.test(issuedBy.trim()) && Number(issuedBy.trim()) > 0
        ? Number(issuedBy.trim())
        : null;

  const newQuote = await prisma.$transaction(async (tx) => {
    // Supersede old active quotes
    await tx.quote.updateMany({
      where: supersedeWhere,
      data: { status: 'SUPERSEDED' },
    });

    // Create single active quote
    const createdQuote = await tx.quote.create({
      data: {
        reference: cleanReference,
        leadId: parsedLeadId || null,
        jobId: parsedJobId || null,
        baseFee: parsedBaseFee,
        vatRate,
        vatAmount,
        totalAmount,
        inclusions:
          inclusions ||
          JSON.stringify([
            'Official RICS Regulated Inspection',
            'Photographic Defect Schedule',
            company.vatStatus === 'REGISTERED' ? '20% UK VAT Included' : 'VAT Not Applicable',
          ]),
        status: 'SENT',
        validUntil: validUntilDate,
        sentAt: new Date(),
        sentById: parsedSentById,
      },
    });

    // Update lead status, estimated value, and selected serviceType
    if (parsedLeadId) {
      await tx.lead.update({
        where: { id: parsedLeadId },
        data: {
          status: 'QUOTE_SENT',
          estimatedValue: totalAmount,
          ...(targetSurveyType ? { serviceType: targetSurveyType } : {}),
        },
      });
    }

    // Ensure Job stage & serviceType reflect quotation if currently active
    if (parsedJobId && job) {
      const jobData = {};
      if (!job.stage || job.stage === 'QUOTE') jobData.stage = 'QUOTE';
      if (targetSurveyType && job.stage !== 'COMPLETE' && !job.cancelled) {
        jobData.serviceType = targetSurveyType;
      }
      if (Object.keys(jobData).length > 0) {
        await tx.job.update({
          where: { id: parsedJobId },
          data: jobData,
        });
      }
    }

    return createdQuote;
  }, { maxWait: 10000, timeout: 15000 });

  // 5. Ensure Customer User exists in users table (Status: PENDING if new)
  let customerUser = null;
  try {
    customerUser = await ensureCustomerUser({
      email: clientEmail,
      name: clientName,
      phone: lead?.clientPhone || job?.clientPhone || null,
    });

    // If new PENDING customer, dispatch portal activation email
    if (customerUser && customerUser.status === 'PENDING') {
      const activationToken = generateActivationToken(customerUser);
      await sendPortalActivationEmail({
        to: clientEmail,
        clientName,
        activationToken,
        propertyAddress,
        postcode: lead?.postcode || job?.postcode || '',
      });
    }
  } catch (userErr) {
    console.error('[issueQuote customer provisioning error]:', userErr.message);
  }

  // 6. P39 Stage 2: Dispatch Quote Issued Email to Customer ONLY (stored total, secure link)
  let emailSent = false;
  let emailError = null;
  try {
    const frontendBase = (process.env.CLIENT_URL || process.env.FRONTEND_URL || 'http://localhost:5175').split(',')[0];
    const targetQuoteLink = `${frontendBase}/customer/my-quotations?quoteRef=${encodeURIComponent(newQuote.reference)}&leadId=${parsedLeadId || ''}&jobId=${parsedJobId || ''}`;

    const lsdSourceData =
      parsedLeadId && lead?.source === 'Local Surveyors Direct'
        ? await prisma.leadSourceData.findUnique({
            where: { leadId: parsedLeadId },
            select: { lsdEstimate: true, lsdEstimate2: true },
          }).catch(() => null)
        : null;

    const partyDisplayName = formatClientPartyLabel({
      clientName,
      clientType: job?.clientType || lead?.clientType || 'INDIVIDUAL',
      clientCompanyName: job?.clientCompanyName || lead?.clientCompanyName || '',
      additionalClients: job?.additionalClients || lead?.additionalClients || [],
    });

    const emailRes = await sendStage2QuoteIssuedEmail({
      quote: newQuote,
      to: clientEmail,
      clientName: partyDisplayName,
      propertyAddress,
      postcode: lead?.postcode || job?.postcode || '',
      serviceType: targetSurveyType,
      quoteLink: targetQuoteLink,
      discount: parsedDiscount,
      isLsdSource: lead?.source === 'Local Surveyors Direct',
      lsdEstimate: lsdSourceData?.lsdEstimate || lsdSourceData?.lsdEstimate2 || null,
    });
    emailSent = Boolean(emailRes?.sent || emailRes?.loggedFallback);
    emailError = emailRes?.error || null;

    await logActivity({
      jobId: parsedJobId,
      leadId: parsedLeadId,
      type: 'QUOTE_SENT',
      actorType: issuedBy ? 'ADMIN' : 'SYSTEM',
      actorId: issuedBy || null,
      summary: `Quote ${newQuote.reference} (£${Number(newQuote.totalAmount).toFixed(2)}) issued`,
      dedupeKey: `quote-sent-${newQuote.id}`,
      metadata: { quoteId: newQuote.id, reference: newQuote.reference, totalAmount: newQuote.totalAmount },
    }).catch(() => {});
  } catch (emailErr) {
    console.error('[sendStage2QuoteIssuedEmail issueQuote error]:', emailErr.message);
    emailError = emailErr.message;
  }

  // 7. Deduplicated In-App Notifications for Customer & Admin
  try {
    if (customerUser?.id) {
      const existingCustNotif = await prisma.notification.findFirst({
        where: {
          userId: customerUser.id,
          role: 'CUSTOMER',
          type: 'QUOTE',
          desc: { contains: newQuote.reference },
        },
      });

      if (!existingCustNotif) {
        await prisma.notification.create({
          data: {
            userId: customerUser.id,
            role: 'CUSTOMER',
            title: `Formal Survey Quotation Ready (£${totalAmount.toFixed(2)})`,
            desc: `A formal RICS quote of £${totalAmount.toFixed(2)} (${newQuote.reference}) has been prepared for ${propertyAddress}.`,
            type: 'QUOTE',
            amount: `£${totalAmount.toFixed(2)}`,
            link: '/customer/my-quotations',
          },
        });
      }
    }
  } catch (notifErr) {
    console.error('[issueQuote notification error]:', notifErr.message);
  }

  return {
    quote: newQuote,
    emailSent,
    emailError,
  };
};
