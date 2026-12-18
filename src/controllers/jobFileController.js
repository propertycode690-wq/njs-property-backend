import { z } from 'zod';
import PDFDocument from 'pdfkit';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import {
  buildEmailHeader,
  buildEmailFooter,
  handleUnconfiguredOrFailedEmail,
} from '../services/emailService.js';
import { getActiveEmailProvider, sendViaProvider } from '../services/emailProvider.js';
import { logActivity, getTimelineForJob } from '../services/activityService.js';

const LOOKUP_CACHE_TTL_MS = 60_000;
let jobFileLookupsCache = { expiresAt: 0, data: null };

async function getJobFileLookups() {
  if (jobFileLookupsCache.data && Date.now() < jobFileLookupsCache.expiresAt) {
    return jobFileLookupsCache.data;
  }
  const [companies, surveyors, contacts] = await Promise.all([
    prisma.company.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, name: true, type: true, branchName: true, contactName: true, contactPhone: true, contactEmail: true },
      orderBy: { name: 'asc' },
    }),
    prisma.user.findMany({
      where: { role: 'SURVEYOR', status: 'ACTIVE' },
      select: { id: true, name: true, email: true },
      orderBy: { name: 'asc' },
    }),
    prisma.contact.findMany({
      select: { id: true, name: true, email: true, phone: true, type: true, companyId: true },
      orderBy: { name: 'asc' },
      take: 200,
    }),
  ]);
  const data = { companies, surveyors, contacts };
  jobFileLookupsCache = { expiresAt: Date.now() + LOOKUP_CACHE_TTL_MS, data };
  return data;
}

const inlinePatchSchema = z
  .object({
    clientName: z.string().trim().min(1).max(191).optional(),
    clientPhone: z.string().trim().max(64).nullable().optional(),
    clientEmail: z.string().trim().email().max(191).optional(),
    propertyAddress: z.string().trim().min(1).max(500).optional(),
    postcode: z.string().trim().min(2).max(16).optional(),
    serviceType: z.string().trim().min(1).max(191).optional(),
    fee: z.union([z.number(), z.string()]).optional(),
    totalIncVat: z.union([z.number(), z.string()]).optional(),
    vatRate: z.union([z.number(), z.string()]).optional(),
    inspectionDate: z.string().nullable().optional(),
    inspectionTime: z.string().trim().max(64).nullable().optional(),
    surveyorId: z.union([z.number().int().positive(), z.null()]).optional(),
    companyId: z.union([z.number().int().positive(), z.null()]).optional(),
    propertyId: z.union([z.number().int().positive(), z.null()]).optional(),
    contactId: z.union([z.number().int().positive(), z.null()]).optional(),
    agentCompanyId: z.union([z.number().int().positive(), z.null()]).optional(),
    agentContactId: z.union([z.number().int().positive(), z.null()]).optional(),
    estateAgentCompanyName: z.string().trim().max(191).nullable().optional(),
    estateAgentName: z.string().trim().max(191).nullable().optional(),
    estateAgentPhone: z.string().trim().max(64).nullable().optional(),
    estateAgentEmail: z.string().trim().max(191).nullable().optional(),
    vendorName: z.string().trim().max(191).nullable().optional(),
    vendorPhone: z.string().trim().max(64).nullable().optional(),
    keyholderName: z.string().trim().max(191).nullable().optional(),
    keyholderPhone: z.string().trim().max(64).nullable().optional(),
    keyholderEmail: z.string().trim().max(191).nullable().optional(),
    accessArrangement: z.string().trim().max(64).nullable().optional(),
    parkingDetails: z.string().trim().max(2000).nullable().optional(),
    keyCollectionDetails: z.string().trim().max(2000).nullable().optional(),
    accessInstructions: z.string().trim().max(2000).nullable().optional(),
    specialInstructions: z.string().trim().max(2000).nullable().optional(),
    clientAccessNote: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();

const noteSchema = z.object({
  noteType: z.enum(['INTERNAL', 'ACCESS']).default('INTERNAL'),
  content: z.string().trim().min(1, 'Note content is required').max(4000),
});

const manualPaymentSchema = z.object({
  amount: z.coerce.number().positive('Amount must be positive'),
  date: z.string().optional(),
  method: z.string().trim().min(1).max(64).default('BACS_TRANSFER'),
  reference: z.string().trim().max(191).optional(),
  notes: z.string().trim().max(1000).optional(),
});

async function loadSettingsMap(keys) {
  const rows = await prisma.systemSetting.findMany({
    where: { key: { in: keys } },
  });
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

/**
 * GET /api/v1/survey-jobs/:id/file
 * Full Job File for ADMIN or assigned SURVEYOR (never accessible to CUSTOMER).
 */
export const getJobFile = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.id, 10);
    if (Number.isNaN(jobId) || jobId <= 0) {
      throw ApiError.badRequest('Invalid job ID');
    }

    const [
      coreJob,
      quotes,
      terms,
      invoices,
      documents,
      jobNotes,
      callLogs,
      complaints,
      auditTimeline,
      appointments,
      reportVersions,
      conversations,
      lookups,
    ] = await Promise.all([
      prisma.job.findUnique({
        where: { id: jobId },
        include: {
          client: { select: { id: true, name: true, email: true, phone: true, status: true } },
          surveyor: {
            select: {
              id: true,
              name: true,
              email: true,
              phone: true,
              surveyorProfile: true,
            },
          },
          company: true,
          property: true,
          contact: true,
          agentCompany: true,
          agentContact: true,
          lead: { include: { sourceData: true } },
        },
      }),
      prisma.quote.findMany({ where: { jobId, deletedAt: null }, orderBy: { createdAt: 'desc' } }),
      prisma.term.findMany({ where: { jobId }, orderBy: { createdAt: 'desc' } }),
      prisma.invoice.findMany({
        where: { jobId },
        include: {
          payments: {
            include: { recordedBy: { select: { id: true, name: true } } },
            orderBy: { date: 'desc' },
          },
          refunds: { orderBy: { createdAt: 'desc' } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.document.findMany({
        where: { jobId },
        include: { uploadedBy: { select: { id: true, name: true, role: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.jobNote.findMany({ where: { jobId }, orderBy: { createdAt: 'desc' } }),
      prisma.callLog.findMany({ where: { jobId }, orderBy: { callTime: 'desc' } }),
      prisma.complaintLog.findMany({ where: { jobId }, orderBy: { createdAt: 'desc' } }),
      prisma.auditLog.findMany({
        where: { jobId },
        include: { user: { select: { id: true, name: true, role: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      prisma.appointment.findMany({ where: { jobId }, orderBy: { start: 'desc' } }),
      prisma.reportVersion.findMany({ where: { jobId }, orderBy: { version: 'desc' } }),
      prisma.conversation.findMany({
        where: { jobId },
        include: {
          messages: { orderBy: { createdAt: 'asc' } },
        },
        orderBy: { lastMessageAt: 'desc' },
      }),
      getJobFileLookups(),
    ]);

    if (!coreJob) {
      throw ApiError.notFound(`Job #${jobId} not found`);
    }

    const job = {
      ...coreJob,
      quotes,
      terms,
      invoices,
      documents,
      jobNotes,
      callLogs,
      complaints,
      auditTimeline,
      appointments,
      reportVersions,
      conversations,
    };

    if (req.user.role === 'SURVEYOR' && job.surveyorId !== req.user.id) {
      throw ApiError.forbidden('You can only view Job Files assigned to you');
    }

    // P35: Mark linked lead as viewed when an ADMIN opens the Job File (non-blocking)
    if (req.user.role === 'ADMIN' && job.leadId && job.lead && !job.lead.viewedAt) {
      prisma.lead
        .update({
          where: { id: job.leadId },
          data: { viewedAt: new Date(), viewedById: req.user.id },
        })
        .catch(() => {});
    }

    const { companies, surveyors, contacts } = lookups;
    const [emails, activityTimeline] = await Promise.all([
      prisma.emailLog.findMany({
        where: {
          OR: [
            { jobId },
            ...(job.leadId ? [{ leadId: job.leadId }] : []),
            ...(job.clientEmail ? [{ recipientEmail: job.clientEmail.toLowerCase().trim() }] : []),
          ],
        },
        orderBy: { sentAt: 'desc' },
        take: 50,
      }),
      req.user.role === 'ADMIN'
        ? getTimelineForJob({ jobId, leadId: job.leadId })
        : Promise.resolve(undefined),
    ]);

    const activeProvider = getActiveEmailProvider();
    return ApiResponse.success(res, {
      job,
      companies,
      surveyors,
      contacts,
      emails,
      ...(activityTimeline !== undefined ? { activityTimeline } : {}),
      emailTrackingInfo: {
        provider: activeProvider,
        openTrackingAvailable: activeProvider === 'resend',
      },
    });
  } catch (error) {
    return next(error);
  }
};

export const getJobActivityTimeline = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.id, 10);
    if (Number.isNaN(jobId) || jobId <= 0) {
      throw ApiError.badRequest('Invalid job ID');
    }
    const job = await prisma.job.findUnique({ where: { id: jobId }, select: { id: true, leadId: true } });
    if (!job) throw ApiError.notFound(`Job #${jobId} not found`);
    const timeline = await getTimelineForJob({ jobId: job.id, leadId: job.leadId });
    return ApiResponse.success(res, { timeline });
  } catch (error) {
    return next(error);
  }
};

/**
 * PATCH /api/v1/survey-jobs/:id/inline
 * Inline field update with AuditLog diff & safe quote revision propagation.
 */
export const inlineUpdateJobFile = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.id, 10);
    if (Number.isNaN(jobId) || jobId <= 0) {
      throw ApiError.badRequest('Invalid job ID');
    }

    const parsed = inlinePatchSchema.safeParse(req.body);
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues.map((i) => i.message).join('; '));
    }

    const existing = await prisma.job.findUnique({
      where: { id: jobId },
      include: {
        quotes: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' } },
        invoices: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!existing) {
      throw ApiError.notFound(`Job #${jobId} not found`);
    }

    const payload = parsed.data;
    const jobUpdateData = {};
    const changeDiffs = [];

    const directFields = [
      'clientName',
      'clientPhone',
      'clientEmail',
      'propertyAddress',
      'postcode',
      'serviceType',
      'inspectionTime',
      'surveyorId',
      'companyId',
      'propertyId',
      'contactId',
      'agentCompanyId',
      'agentContactId',
      'estateAgentCompanyName',
      'estateAgentName',
      'estateAgentPhone',
      'estateAgentEmail',
      'vendorName',
      'vendorPhone',
      'keyholderName',
      'keyholderPhone',
      'keyholderEmail',
      'accessArrangement',
      'parkingDetails',
      'keyCollectionDetails',
      'accessInstructions',
      'specialInstructions',
      'clientAccessNote',
    ];

    for (const field of directFields) {
      if (payload[field] !== undefined) {
        const oldVal = existing[field] ?? null;
        const newVal = payload[field] === '' ? null : payload[field];
        if (String(oldVal ?? '') !== String(newVal ?? '')) {
          jobUpdateData[field] = newVal;
          changeDiffs.push(`${field}: '${oldVal ?? ''}' -> '${newVal ?? ''}'`);
        }
      }
    }

    if (payload.inspectionDate !== undefined) {
      const nextDate = payload.inspectionDate ? new Date(payload.inspectionDate) : null;
      if (nextDate && Number.isNaN(nextDate.getTime())) {
        throw ApiError.badRequest('Invalid inspectionDate');
      }
      const oldIso = existing.inspectionDate ? existing.inspectionDate.toISOString().slice(0, 10) : '';
      const newIso = nextDate ? nextDate.toISOString().slice(0, 10) : '';
      if (oldIso !== newIso) {
        jobUpdateData.inspectionDate = nextDate;
        changeDiffs.push(`inspectionDate: '${oldIso}' -> '${newIso}'`);
      }
    }

    let feePropagation = null;
    let newFee = null;
    let requestedVatRate = null;
    let requestedTotalIncVat = null;

    if (payload.vatRate !== undefined) {
      const vr = Number(payload.vatRate);
      if (!Number.isFinite(vr) || vr < 0 || vr > 100) {
        throw ApiError.badRequest('VAT rate must be between 0 and 100');
      }
      requestedVatRate = Math.round(vr * 100) / 100;
    }

    if (payload.totalIncVat !== undefined) {
      const t = Number(payload.totalIncVat);
      if (!Number.isFinite(t) || t < 0) {
        throw ApiError.badRequest('Total inc VAT must be a non-negative number');
      }
      requestedTotalIncVat = Math.round(t * 100) / 100;
    }

    if (payload.fee !== undefined) {
      const n = Number(payload.fee);
      if (!Number.isFinite(n) || n < 0) {
        throw ApiError.badRequest('Fee must be a non-negative number');
      }
      newFee = Math.round(n * 100) / 100;
    }

    const updated = await prisma.$transaction(async (tx) => {
      let jobRow = existing;
      if (Object.keys(jobUpdateData).length > 0) {
        jobRow = await tx.job.update({
          where: { id: jobId },
          data: jobUpdateData,
        });
      }

      if (newFee !== null || requestedTotalIncVat !== null || requestedVatRate !== null) {
        const latestQuote = existing.quotes[0] || null;
        const hasPaidInvoice = existing.invoices.some((i) => i.status === 'PAID');
        const vatRate = requestedVatRate !== null ? requestedVatRate : (latestQuote ? Number(latestQuote.vatRate) : 20);

        let computedBaseFee = newFee;
        let vatAmount = 0;
        let totalAmount = 0;

        if (requestedTotalIncVat !== null) {
          totalAmount = requestedTotalIncVat;
          computedBaseFee = Math.round((totalAmount / (1 + vatRate / 100)) * 100) / 100;
          vatAmount = Math.round((totalAmount - computedBaseFee) * 100) / 100;
        } else if (computedBaseFee !== null) {
          vatAmount = Math.round(computedBaseFee * (vatRate / 100) * 100) / 100;
          totalAmount = Math.round((computedBaseFee + vatAmount) * 100) / 100;
        } else if (latestQuote) {
          computedBaseFee = Number(latestQuote.baseFee);
          vatAmount = Math.round(computedBaseFee * (vatRate / 100) * 100) / 100;
          totalAmount = Math.round((computedBaseFee + vatAmount) * 100) / 100;
        }

        if (computedBaseFee !== null) {
          if (!latestQuote) {
            const created = await tx.quote.create({
              data: {
                reference: `Q-${existing.reference}-R1`,
                jobId,
                leadId: existing.leadId,
                baseFee: computedBaseFee,
                vatRate,
                vatAmount,
                totalAmount,
                status: 'DRAFT',
              },
            });
            feePropagation = { action: 'CREATED_DRAFT_QUOTE', quoteId: created.id, paidInvoiceUntouched: hasPaidInvoice };
            changeDiffs.push(`fee: 'none' -> '${computedBaseFee.toFixed(2)}' (inc VAT '${totalAmount.toFixed(2)}' @ ${vatRate}%, draft quote created)`);
          } else if (latestQuote.status === 'DRAFT') {
            const oldFee = Number(latestQuote.baseFee);
            const oldVatRate = Number(latestQuote.vatRate);
            const oldTotal = Number(latestQuote.totalAmount);
            if (oldFee !== computedBaseFee || oldVatRate !== vatRate || oldTotal !== totalAmount) {
              await tx.quote.update({
                where: { id: latestQuote.id },
                data: { baseFee: computedBaseFee, vatRate, vatAmount, totalAmount },
              });
              feePropagation = { action: 'UPDATED_DRAFT_QUOTE', quoteId: latestQuote.id, paidInvoiceUntouched: hasPaidInvoice };
              changeDiffs.push(`fee: '${oldFee.toFixed(2)}' -> '${computedBaseFee.toFixed(2)}' (inc VAT '${totalAmount.toFixed(2)}' @ ${vatRate}%, draft quote updated)`);
            }
          } else {
            // Already issued/sent/accepted: create a revision, never silently overwrite a paid invoice
            const oldFee = Number(latestQuote.baseFee);
            const oldVatRate = Number(latestQuote.vatRate);
            const oldTotal = Number(latestQuote.totalAmount);
            if (oldFee !== computedBaseFee || oldVatRate !== vatRate || oldTotal !== totalAmount) {
              const revNum = existing.quotes.length + 1;
              const created = await tx.quote.create({
                data: {
                  reference: `Q-${existing.reference}-R${revNum}-${Date.now().toString().slice(-4)}`,
                  jobId,
                  leadId: existing.leadId,
                  baseFee: computedBaseFee,
                  vatRate,
                  vatAmount,
                  totalAmount,
                  status: 'DRAFT',
                },
              });
              feePropagation = {
                action: 'CREATED_REVISION_QUOTE',
                quoteId: created.id,
                paidInvoiceUntouched: hasPaidInvoice,
              };
              changeDiffs.push(
                `fee: '${oldFee.toFixed(2)}' -> '${computedBaseFee.toFixed(2)}' (inc VAT '${totalAmount.toFixed(2)}' @ ${vatRate}%, revision ${created.reference} created${hasPaidInvoice ? '; paid invoice preserved' : ''})`
              );
            }
          }
        }
      }

      if (changeDiffs.length > 0) {
        await tx.auditLog.create({
          data: {
            jobId,
            userId: req.user.id,
            action: 'JOB_INLINE_EDIT',
            details: `${req.user.name || req.user.email} updated: ${changeDiffs.join('; ')}`,
          },
        });
      }

      return jobRow;
    });

    if (changeDiffs.length > 0) {
      await logActivity({
        jobId,
        leadId: updated?.leadId || null,
        type: 'FIELD_EDITED',
        actorType: req.user.role,
        actorId: req.user.id,
        summary: `${req.user.name || req.user.email} updated: ${changeDiffs.join('; ')}`,
        metadata: { changes: changeDiffs },
      }).catch(() => {});
    }

    return ApiResponse.success(
      res,
      {
        job: updated,
        changes: changeDiffs,
        feePropagation,
      },
      changeDiffs.length > 0 ? 'Job file updated' : 'No changes detected'
    );
  } catch (error) {
    return next(error);
  }
};

/**
 * POST /api/v1/survey-jobs/:id/notes
 * Add INTERNAL or ACCESS note with author + timestamp (never visible to customers).
 */
export const addJobNote = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.id, 10);
    if (Number.isNaN(jobId) || jobId <= 0) {
      throw ApiError.badRequest('Invalid job ID');
    }

    const parsed = noteSchema.safeParse(req.body);
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues.map((i) => i.message).join('; '));
    }

    const job = await prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw ApiError.notFound(`Job #${jobId} not found`);

    if (req.user.role === 'SURVEYOR' && job.surveyorId !== req.user.id) {
      throw ApiError.forbidden('You can only add notes to jobs assigned to you');
    }

    const note = await prisma.$transaction(async (tx) => {
      const created = await tx.jobNote.create({
        data: {
          jobId,
          authorId: req.user.id,
          authorName: req.user.name || req.user.email,
          noteType: parsed.data.noteType,
          content: parsed.data.content,
        },
      });
      await tx.auditLog.create({
        data: {
          jobId,
          userId: req.user.id,
          action: 'JOB_NOTE_ADDED',
          details: `${req.user.name || req.user.email} added ${parsed.data.noteType} note`,
        },
      });
      return created;
    });

    await logActivity({
      jobId,
      leadId: job.leadId || null,
      type: 'NOTE_ADDED',
      actorType: req.user.role,
      actorId: req.user.id,
      summary: `${req.user.name || req.user.email} added ${parsed.data.noteType} note`,
      dedupeKey: `note-${note.id}`,
      metadata: { noteId: note.id, noteType: parsed.data.noteType },
    }).catch(() => {});

    return ApiResponse.created(res, { note }, 'Note added');
  } catch (error) {
    return next(error);
  }
};

/**
 * PATCH /api/v1/survey-jobs/:id/notes/:noteId
 * Edit an existing INTERNAL or ACCESS job note.
 */
export const updateJobNote = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.id, 10);
    const noteId = parseInt(req.params.noteId, 10);
    if (Number.isNaN(jobId) || jobId <= 0 || Number.isNaN(noteId) || noteId <= 0) {
      throw ApiError.badRequest('Invalid job ID or note ID');
    }

    const content = String(req.body?.content || '').trim();
    if (!content) {
      throw ApiError.badRequest('Note content cannot be empty');
    }

    const job = await prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw ApiError.notFound(`Job #${jobId} not found`);

    if (req.user.role === 'SURVEYOR' && job.surveyorId !== req.user.id) {
      throw ApiError.forbidden('You can only edit notes on jobs assigned to you');
    }

    const existingNote = await prisma.jobNote.findFirst({ where: { id: noteId, jobId } });
    if (!existingNote) throw ApiError.notFound(`Note #${noteId} not found for this job`);

    const note = await prisma.$transaction(async (tx) => {
      const updated = await tx.jobNote.update({
        where: { id: noteId },
        data: { content },
      });
      await tx.auditLog.create({
        data: {
          jobId,
          userId: req.user.id,
          action: 'JOB_NOTE_UPDATED',
          details: `${req.user.name || req.user.email} updated ${existingNote.noteType} note #${noteId}`,
        },
      });
      return updated;
    });

    return ApiResponse.success(res, { note }, 'Note updated');
  } catch (error) {
    return next(error);
  }
};

/**
 * DELETE /api/v1/survey-jobs/:id/notes/:noteId
 * Delete an existing INTERNAL or ACCESS job note.
 */
export const deleteJobNote = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.id, 10);
    const noteId = parseInt(req.params.noteId, 10);
    if (Number.isNaN(jobId) || jobId <= 0 || Number.isNaN(noteId) || noteId <= 0) {
      throw ApiError.badRequest('Invalid job ID or note ID');
    }

    const job = await prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw ApiError.notFound(`Job #${jobId} not found`);

    if (req.user.role === 'SURVEYOR' && job.surveyorId !== req.user.id) {
      throw ApiError.forbidden('You can only delete notes on jobs assigned to you');
    }

    const existingNote = await prisma.jobNote.findFirst({ where: { id: noteId, jobId } });
    if (!existingNote) throw ApiError.notFound(`Note #${noteId} not found for this job`);

    await prisma.$transaction(async (tx) => {
      await tx.jobNote.delete({ where: { id: noteId } });
      await tx.auditLog.create({
        data: {
          jobId,
          userId: req.user.id,
          action: 'JOB_NOTE_DELETED',
          details: `${req.user.name || req.user.email} deleted ${existingNote.noteType} note #${noteId}`,
        },
      });
    });

    return ApiResponse.success(res, { noteId }, 'Note deleted');
  } catch (error) {
    return next(error);
  }
};

/**
 * Ensure an invoice exists for the job (using latest quote if needed), then send Payment Request or Reminder.
 */
async function handlePaymentEmail(req, res, next, isReminder) {
  try {
    const jobId = parseInt(req.params.id, 10);
    if (Number.isNaN(jobId) || jobId <= 0) {
      throw ApiError.badRequest('Invalid job ID');
    }

    const job = await prisma.job.findUnique({
      where: { id: jobId },
      include: {
        invoices: { orderBy: { createdAt: 'desc' } },
        quotes: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' } },
      },
    });
    if (!job) throw ApiError.notFound(`Job #${jobId} not found`);

    let invoice = job.invoices[0] || null;
    if (!invoice) {
      const quote = job.quotes[0];
      if (!quote) {
        throw ApiError.badRequest('Cannot send payment request without an invoice or quote.');
      }
      invoice = await prisma.invoice.create({
        data: {
          invoiceNumber: `INV-${job.reference}-${Date.now().toString().slice(-4)}`,
          jobId,
          clientName: job.clientName,
          clientEmail: job.clientEmail,
          subtotal: quote.baseFee,
          vatAmount: quote.vatAmount,
          total: quote.totalAmount,
          status: 'PENDING',
          bacsReference: job.reference,
        },
      });
    }

    if (isReminder && (invoice.reminderCount || 0) >= 3) {
      throw ApiError.badRequest('Maximum of 3 payment reminders already sent for this invoice.');
    }

    const settings = await loadSettingsMap([
      'bank_account_name',
      'bank_sort_code',
      'bank_account_number',
      'company_name',
      'company_phone',
      'company_email',
    ]);

    const ref = invoice.bacsReference || job.reference;
    const amountStr = Number(invoice.total).toFixed(2);
    const subtotalStr = Number(invoice.subtotal || 0).toFixed(2);
    const vatStr = Number(invoice.vatAmount || 0).toFixed(2);
    const subject = isReminder
      ? `Invoice Payment Reminder: ${job.serviceType} (${job.reference})`
      : `Invoice Attached — Please Make Payment: ${job.serviceType} (${job.reference})`;

    const html = `
      ${buildEmailHeader(isReminder ? 'NJS PROPERTY GROUP — INVOICE REMINDER' : 'NJS PROPERTY GROUP — INVOICE & PAYMENT REQUEST')}
      <p>Dear ${job.clientName},</p>
      <p>${
        isReminder
          ? 'This is a gentle reminder that payment is due for the attached invoice regarding your survey instruction.'
          : 'Here is your invoice for your survey instruction. Please arrange payment using the bank transfer details below (a PDF copy is attached).'
      }</p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:16px;margin:16px 0;">
        <p style="margin:4px 0;"><strong>Invoice Number:</strong> ${invoice.invoiceNumber}</p>
        <p style="margin:4px 0;"><strong>Property:</strong> ${job.propertyAddress || 'Subject Property'}</p>
        <p style="margin:4px 0;"><strong>Subtotal:</strong> £${subtotalStr}</p>
        <p style="margin:4px 0;"><strong>VAT:</strong> £${vatStr}</p>
        <p style="margin:4px 0;"><strong>Total Due:</strong> £${amountStr}</p>
        <p style="margin:4px 0;"><strong>Payment Reference:</strong> ${ref}</p>
        <p style="margin:4px 0;"><strong>Account Name:</strong> ${settings.bank_account_name || 'NJS Property Group Ltd'}</p>
        <p style="margin:4px 0;"><strong>Sort Code:</strong> ${settings.bank_sort_code || 'Pending confirmation'}</p>
        <p style="margin:4px 0;"><strong>Account Number:</strong> ${settings.bank_account_number || 'Pending confirmation'}</p>
      </div>
      <p>Once transferred, you can confirm payment in your Customer Portal or reply to this email.</p>
      ${buildEmailFooter()}
    `;

    let invoiceAttachment = [];
    try {
      const pdfBuffer = await new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: 'A4', margin: 50 });
        const chunks = [];
        doc.on('data', (c) => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
        doc.fontSize(18).fillColor('#0B1F4D').text('NJS PROPERTY GROUP LTD', 50, 50);
        doc.fontSize(9).fillColor('#475569').text('Belmont House, Belmont Road, Uxbridge, UB8 1HE | 0333 305 2777 | info@njspropertygroup.com', 50, 74);
        doc.fontSize(18).fillColor('#0B1F4D').text('INVOICE', 430, 50, { align: 'right' });
        doc.moveDown(1.5);
        doc.fontSize(10).fillColor('#0F172A').text(`Bill To: ${job.clientName || 'Client'}`, 50, 115);
        doc.text(`Invoice No: ${invoice.invoiceNumber}`, 350, 115, { align: 'right' });
        doc.text(`Date: ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`, 350, 130, { align: 'right' });
        doc.text(`Property: ${job.propertyAddress || 'Subject Property'} ${job.postcode || ''}`, 50, 145);
        doc.rect(50, 180, 495, 24).fill('#0B1F4D');
        doc.fillColor('#FFFFFF').fontSize(10).text('DESCRIPTION', 60, 187).text('AMOUNT', 430, 187, { align: 'right', width: 105 });
        doc.fillColor('#0F172A').fontSize(10).text(`${job.serviceType || 'RICS Survey'} — Site inspection and survey report`, 60, 218, { width: 350 });
        doc.text(`£${subtotalStr}`, 430, 218, { align: 'right', width: 105 });
        doc.text(`Subtotal: £${subtotalStr}`, 350, 270, { align: 'right' });
        doc.text(`VAT: £${vatStr}`, 350, 286, { align: 'right' });
        doc.fontSize(12).fillColor('#0B1F4D').text(`TOTAL DUE: £${amountStr}`, 350, 306, { align: 'right' });
        doc.fontSize(9).fillColor('#334155').text(`PAYMENT BY BANK TRANSFER: ${settings.bank_account_name || 'NJS Property Group Ltd'} | Sort Code: ${settings.bank_sort_code || 'Pending'} | Account: ${settings.bank_account_number || 'Pending'} | Ref: ${ref}`, 50, 360, { width: 495 });
        doc.end();
      });
      invoiceAttachment = [
        {
          filename: `NJS-Invoice-${(job.postcode || job.reference || invoice.invoiceNumber).replace(/\s+/g, '-')}.pdf`,
          content: pdfBuffer,
          contentType: 'application/pdf',
        },
      ];
    } catch {
      invoiceAttachment = [];
    }

    const templateKey = isReminder ? 'PAYMENT_REMINDER' : 'PAYMENT_REQUEST';
    const sendRes = await sendViaProvider({
      from: process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>',
      to: job.clientEmail,
      subject,
      html,
      attachments: invoiceAttachment.length > 0 ? invoiceAttachment : undefined,
      jobId,
      templateKey,
      recipientRole: 'CUSTOMER',
    });

    let emailResult = { sent: Boolean(sendRes?.success), id: sendRes?.messageId || null };
    if (!sendRes?.success) {
      await handleUnconfiguredOrFailedEmail({
        to: job.clientEmail,
        subject,
        html,
        jobId,
        templateKey,
        isUnconfigured: sendRes?.provider === 'not_configured',
        error: sendRes?.error || 'Email provider not configured',
      });
    }

    if (isReminder) {
      await prisma.invoice.update({
        where: { id: invoice.id },
        data: {
          reminderCount: { increment: 1 },
          lastReminderAt: new Date(),
        },
      });
    }

    await prisma.auditLog.create({
      data: {
        jobId,
        userId: req.user.id,
        action: isReminder ? 'PAYMENT_REMINDER_SENT' : 'PAYMENT_REQUEST_SENT',
        details: `${req.user.name || req.user.email} triggered ${isReminder ? 'payment reminder' : 'payment request'} for ${invoice.invoiceNumber} (£${amountStr})`,
      },
    });

    await logActivity({
      jobId,
      type: isReminder ? 'PAYMENT_REMINDER_SENT' : 'PAYMENT_REQUEST_SENT',
      actorType: req.user.role,
      actorId: req.user.id,
      summary: `${req.user.name || req.user.email} sent ${isReminder ? 'payment reminder' : 'payment request'} for ${invoice.invoiceNumber} (£${amountStr})`,
      metadata: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber },
    }).catch(() => {});

    return ApiResponse.success(
      res,
      {
        invoiceId: invoice.id,
        bacsReference: ref,
        emailDispatched: emailResult.sent,
      },
      isReminder ? 'Payment reminder processed' : 'Payment request processed'
    );
  } catch (error) {
    return next(error);
  }
}

export const sendPaymentRequest = (req, res, next) => handlePaymentEmail(req, res, next, false);
export const sendPaymentReminder = (req, res, next) => handlePaymentEmail(req, res, next, true);

/**
 * POST /api/v1/survey-jobs/:id/payments/manual
 * Record a manual payment against the job's invoice.
 */
export const addManualPayment = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.id, 10);
    if (Number.isNaN(jobId) || jobId <= 0) {
      throw ApiError.badRequest('Invalid job ID');
    }

    const parsed = manualPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues.map((i) => i.message).join('; '));
    }

    const job = await prisma.job.findUnique({
      where: { id: jobId },
      include: {
        invoices: { orderBy: { createdAt: 'desc' } },
        quotes: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' } },
      },
    });
    if (!job) throw ApiError.notFound(`Job #${jobId} not found`);

    const result = await prisma.$transaction(async (tx) => {
      let invoice = job.invoices[0] || null;
      if (!invoice) {
        const quote = job.quotes[0];
        const total = quote ? Number(quote.totalAmount) : parsed.data.amount;
        const subtotal = quote ? Number(quote.baseFee) : Math.round((total / 1.2) * 100) / 100;
        const vatAmount = Math.round((total - subtotal) * 100) / 100;
        invoice = await tx.invoice.create({
          data: {
            invoiceNumber: `INV-${job.reference}-${Date.now().toString().slice(-4)}`,
            jobId,
            clientName: job.clientName,
            clientEmail: job.clientEmail,
            subtotal,
            vatAmount,
            total,
            status: 'PENDING',
            bacsReference: parsed.data.reference || job.reference,
          },
        });
      }

      const payment = await tx.payment.create({
        data: {
          invoiceId: invoice.id,
          amount: parsed.data.amount,
          date: parsed.data.date ? new Date(parsed.data.date) : new Date(),
          method: parsed.data.method,
          reference: parsed.data.reference || job.reference,
          notes: parsed.data.notes || null,
          recordedById: req.user.id,
          status: 'RECORDED',
        },
      });

      await tx.auditLog.create({
        data: {
          jobId,
          userId: req.user.id,
          action: 'MANUAL_PAYMENT_RECORDED',
          details: `${req.user.name || req.user.email} recorded manual payment £${parsed.data.amount.toFixed(2)} (${parsed.data.method}) ref ${payment.reference || 'N/A'}`,
        },
      });

      return { invoice, payment };
    });

    return ApiResponse.created(res, result, 'Manual payment recorded');
  } catch (error) {
    return next(error);
  }
};
