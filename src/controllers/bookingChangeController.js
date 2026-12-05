import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { notifyAdmins } from '../services/adminNotificationService.js';
import { bookAppointmentAtomic } from '../services/availabilityService.js';
import { generateCreditNotePdf } from '../services/creditNotePdfService.js';
import { sendViaProvider } from '../services/emailProvider.js';
import { formatLondonDate, formatLondonTime } from '../utils/londonTime.js';

const changeReqSchema = z.object({
  reason: z.string().trim().min(3).max(2000),
  preferredDate: z.string().trim().max(32).optional(),
  preferredTime: z.string().trim().max(32).optional(),
});

const refundSchema = z.object({
  invoiceId: z.coerce.number().int().positive(),
  amount: z.coerce.number().positive(),
  reason: z.string().trim().min(3).max(2000),
  status: z.enum(['PENDING', 'PAID']).optional().default('PENDING'),
  bankReference: z.string().trim().max(120).optional(),
  refundDate: z.string().optional(),
});

async function assertCustomerOwnsJob(user, jobId) {
  const job = await prisma.job.findUnique({ where: { id: jobId } });
  if (!job) throw ApiError.notFound(`Job #${jobId} not found`);
  const userEmail = (user.email || '').toLowerCase().trim();
  const owns = job.clientId === user.id || (job.clientEmail && job.clientEmail.toLowerCase().trim() === userEmail);
  if (!owns) throw ApiError.notFound(`Job #${jobId} not found`);
  return job;
}

export const requestCustomerReschedule = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.jobId, 10);
    const job = await assertCustomerOwnsJob(req.user, jobId);

    const parsed = changeReqSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues[0]?.message || 'Reason is required');
    }

    const activeAppt = await prisma.appointment.findFirst({
      where: { jobId: job.id, status: 'SCHEDULED' },
      orderBy: { start: 'desc' },
    });

    const changeRequest = await prisma.bookingChangeRequest.create({
      data: {
        jobId: job.id,
        appointmentId: activeAppt?.id || null,
        customerId: req.user.id,
        requestType: 'RESCHEDULE',
        reason: parsed.data.reason,
        preferredDate: parsed.data.preferredDate || null,
        preferredTime: parsed.data.preferredTime || null,
        status: 'PENDING',
      },
    });

    await prisma.auditLog.create({
      data: {
        jobId: job.id,
        userId: req.user.id,
        action: 'RESCHEDULE_REQUESTED',
        details: `Customer requested reschedule (${parsed.data.preferredDate || 'flexible'}): ${parsed.data.reason}`,
      },
    });

    await notifyAdmins('RESCHEDULE_REQUESTED', {
      customerName: req.user.name,
      jobReference: job.reference,
      summary: `${req.user.name} requested a reschedule for ${job.reference}: ${parsed.data.reason}`,
    });

    return ApiResponse.created(res, { changeRequest }, 'Reschedule request submitted for admin review');
  } catch (error) {
    next(error);
  }
};

export const requestCustomerCancellation = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.jobId, 10);
    const job = await assertCustomerOwnsJob(req.user, jobId);

    const parsed = changeReqSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues[0]?.message || 'Reason is required');
    }

    const activeAppt = await prisma.appointment.findFirst({
      where: { jobId: job.id, status: 'SCHEDULED' },
      orderBy: { start: 'desc' },
    });

    const changeRequest = await prisma.bookingChangeRequest.create({
      data: {
        jobId: job.id,
        appointmentId: activeAppt?.id || null,
        customerId: req.user.id,
        requestType: 'CANCELLATION',
        reason: parsed.data.reason,
        status: 'PENDING',
      },
    });

    await prisma.auditLog.create({
      data: {
        jobId: job.id,
        userId: req.user.id,
        action: 'CANCELLATION_REQUESTED',
        details: `Customer requested cancellation: ${parsed.data.reason}`,
      },
    });

    await notifyAdmins('CANCELLATION_REQUESTED', {
      customerName: req.user.name,
      jobReference: job.reference,
      summary: `${req.user.name} requested cancellation for ${job.reference}: ${parsed.data.reason}`,
    });

    return ApiResponse.created(res, { changeRequest }, 'Cancellation request submitted for admin review');
  } catch (error) {
    next(error);
  }
};

export const getCustomerChangeRequests = async (req, res, next) => {
  try {
    const requests = await prisma.bookingChangeRequest.findMany({
      where: { customerId: req.user.id },
      select: {
        id: true,
        jobId: true,
        requestType: true,
        preferredDate: true,
        preferredTime: true,
        status: true,
        reviewedAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    return ApiResponse.success(res, { requests });
  } catch (error) {
    next(error);
  }
};

export const listAdminBookingChanges = async (req, res, next) => {
  try {
    const [requests, policyRows] = await Promise.all([
      prisma.bookingChangeRequest.findMany({
        include: {
          job: {
            select: {
              id: true,
              reference: true,
              propertyAddress: true,
              postcode: true,
              serviceType: true,
              inspectionDate: true,
              inspectionTime: true,
              surveyorId: true,
              cancelled: true,
            },
          },
          customer: { select: { id: true, name: true, email: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.systemSetting.findMany({
        where: {
          key: {
            in: ['cancellation_fee_percent', 'cancellation_notice_hours', 'cancellation_policy_summary'],
          },
        },
      }),
    ]);

    const policy = Object.fromEntries(policyRows.map((r) => [r.key, r.value]));
    return ApiResponse.success(res, { requests, cancellationPolicy: policy });
  } catch (error) {
    next(error);
  }
};

export const approveBookingChangeRequest = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.bookingChangeRequest.findUnique({
      where: { id },
      include: {
        job: { include: { surveyor: { select: { id: true, name: true, email: true } } } },
      },
    });
    if (!existing) throw ApiError.notFound('Booking change request not found');
    if (existing.status !== 'PENDING') {
      throw ApiError.badRequest(`Request already ${existing.status}`);
    }

    if (existing.requestType === 'RESCHEDULE') {
      const { surveyorId, start, end, adminNotes } = req.body || {};
      const targetSurveyorId = parseInt(surveyorId || existing.job.surveyorId, 10);
      if (!targetSurveyorId || !start || !end) {
        throw ApiError.badRequest('surveyorId, start, and end are required to approve a reschedule');
      }

      // Release existing scheduled appointments on this job before booking new slot
      const oldAppts = await prisma.appointment.findMany({
        where: { jobId: existing.jobId, status: 'SCHEDULED' },
      });
      if (oldAppts.length > 0) {
        await prisma.appointment.updateMany({
          where: { jobId: existing.jobId, status: 'SCHEDULED' },
          data: { status: 'CANCELLED' },
        });
      }

      const booked = await bookAppointmentAtomic({
        jobId: existing.jobId,
        surveyorId: targetSurveyorId,
        start,
        end,
        createdById: req.user.id,
      });

      const updatedReq = await prisma.bookingChangeRequest.update({
        where: { id },
        data: {
          status: 'APPROVED',
          reviewedById: req.user.id,
          reviewedAt: new Date(),
          adminNotes: adminNotes || null,
        },
      });

      await prisma.auditLog.create({
        data: {
          jobId: existing.jobId,
          userId: req.user.id,
          action: 'RESCHEDULE_APPROVED',
          details: `Reschedule #${id} approved for ${formatLondonDate(start)} ${formatLondonTime(start)}-${formatLondonTime(end)}.`,
        },
      });

      return ApiResponse.success(res, { changeRequest: updatedReq, appointment: booked.appointment }, 'Reschedule approved and diary updated');
    }

    // CANCELLATION approval
    const { adminNotes } = req.body || {};
    const result = await cancelJobInternal({
      jobId: existing.jobId,
      reason: existing.reason,
      adminUserId: req.user.id,
    });

    const updatedReq = await prisma.bookingChangeRequest.update({
      where: { id },
      data: {
        status: 'APPROVED',
        reviewedById: req.user.id,
        reviewedAt: new Date(),
        adminNotes: adminNotes || null,
      },
    });

    return ApiResponse.success(res, { changeRequest: updatedReq, ...result }, 'Cancellation approved and slot freed');
  } catch (error) {
    next(error);
  }
};

export const rejectBookingChangeRequest = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.bookingChangeRequest.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Booking change request not found');
    if (existing.status !== 'PENDING') {
      throw ApiError.badRequest(`Request already ${existing.status}`);
    }

    const { adminNotes } = req.body || {};
    const updated = await prisma.bookingChangeRequest.update({
      where: { id },
      data: {
        status: 'REJECTED',
        reviewedById: req.user.id,
        reviewedAt: new Date(),
        adminNotes: adminNotes || null,
      },
    });

    await prisma.auditLog.create({
      data: {
        jobId: existing.jobId,
        userId: req.user.id,
        action: `${existing.requestType}_REJECTED`,
        details: `${existing.requestType} request #${id} rejected by ${req.user.name}. ${adminNotes || ''}`,
      },
    });

    return ApiResponse.success(res, { changeRequest: updated }, 'Request rejected; existing booking unchanged');
  } catch (error) {
    next(error);
  }
};

async function cancelJobInternal({ jobId, reason, adminUserId }) {
  const job = await prisma.job.findUnique({
    where: { id: jobId },
    include: { invoices: true, surveyor: { select: { id: true, name: true, email: true } } },
  });
  if (!job) throw ApiError.notFound(`Job #${jobId} not found`);

  await prisma.$transaction(async (tx) => {
    await tx.appointment.updateMany({
      where: { jobId, status: 'SCHEDULED' },
      data: { status: 'CANCELLED' },
    });

    await tx.job.update({
      where: { id: jobId },
      data: {
        cancelled: true,
        cancelledAt: new Date(),
        cancellationReason: reason || 'Cancelled by Admin',
        cancelledById: adminUserId,
      },
    });

    if (job.surveyorId) {
      const activeCount = await tx.job.count({
        where: {
          surveyorId: job.surveyorId,
          cancelled: false,
          stage: { in: ['BOOKED', 'INSPECTED', 'DRAFTING', 'QA_REVIEW'] },
        },
      });
      await tx.surveyorProfile.updateMany({
        where: { userId: job.surveyorId },
        data: { activeLoad: activeCount },
      });
    }

    await tx.auditLog.create({
      data: {
        jobId,
        userId: adminUserId,
        action: 'JOB_CANCELLED',
        details: `Job ${job.reference} marked CANCELLED. Slot freed. Reason: ${reason || 'N/A'}`,
      },
    });
  });

  const paidInvoices = job.invoices.filter((i) => i.status === 'PAID');
  return {
    jobId,
    cancelled: true,
    refundEligibleInvoices: paidInvoices.map((i) => ({
      id: i.id,
      invoiceNumber: i.invoiceNumber,
      total: Number(i.total),
    })),
  };
}

export const adminCancelJob = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.jobId, 10);
    const { reason } = req.body || {};
    if (!reason || !String(reason).trim()) {
      throw ApiError.badRequest('Cancellation reason is required');
    }
    const result = await cancelJobInternal({
      jobId,
      reason: String(reason).trim(),
      adminUserId: req.user.id,
    });
    return ApiResponse.success(res, result, 'Job cancelled and appointment slot freed');
  } catch (error) {
    next(error);
  }
};

export const adminReassignSurveyorSlot = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.jobId, 10);
    const { surveyorId, start, end } = req.body || {};
    const newSurveyorId = parseInt(surveyorId, 10);
    if (!newSurveyorId || !start || !end) {
      throw ApiError.badRequest('surveyorId, start, and end are required');
    }

    const job = await prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw ApiError.notFound(`Job #${jobId} not found`);

    const oldSurveyorId = job.surveyorId;
    await prisma.appointment.updateMany({
      where: { jobId, status: 'SCHEDULED' },
      data: { status: 'CANCELLED' },
    });

    const booked = await bookAppointmentAtomic({
      jobId,
      surveyorId: newSurveyorId,
      start,
      end,
      createdById: req.user.id,
    });

    if (oldSurveyorId && oldSurveyorId !== newSurveyorId) {
      const oldLoad = await prisma.job.count({
        where: {
          surveyorId: oldSurveyorId,
          cancelled: false,
          stage: { in: ['BOOKED', 'INSPECTED', 'DRAFTING', 'QA_REVIEW'] },
        },
      });
      await prisma.surveyorProfile.updateMany({
        where: { userId: oldSurveyorId },
        data: { activeLoad: oldLoad },
      });
    }

    await prisma.auditLog.create({
      data: {
        jobId,
        userId: req.user.id,
        action: 'SURVEYOR_REASSIGNED',
        details: `Reassigned from surveyor #${oldSurveyorId || 'none'} to #${newSurveyorId} (${formatLondonDate(start)} ${formatLondonTime(start)}).`,
      },
    });

    return ApiResponse.success(res, { appointment: booked.appointment, surveyor: booked.surveyor }, 'Surveyor reassigned');
  } catch (error) {
    next(error);
  }
};

export const createBacsRefund = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.jobId, 10);
    const parsed = refundSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues[0]?.message || 'Invalid refund data');
    }
    const d = parsed.data;

    const job = await prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw ApiError.notFound(`Job #${jobId} not found`);

    const invoice = await prisma.invoice.findFirst({
      where: { id: d.invoiceId, jobId },
      include: { refunds: true },
    });
    if (!invoice) throw ApiError.notFound(`Invoice #${d.invoiceId} not found for this job`);

    const existingRefundTotal = (invoice.refunds || []).reduce(
      (acc, r) => acc.add(new Prisma.Decimal(r.amount)),
      new Prisma.Decimal(0)
    );
    const newRefundDec = new Prisma.Decimal(d.amount).toDecimalPlaces(2);
    const invoiceTotal = new Prisma.Decimal(invoice.total).toDecimalPlaces(2);
    const cumulativeRefund = existingRefundTotal.add(newRefundDec);

    if (cumulativeRefund.greaterThan(invoiceTotal)) {
      throw ApiError.badRequest(`Refund amount exceeds remaining refundable balance (£${invoiceTotal.sub(existingRefundTotal).toFixed(2)}).`);
    }

    const creditNoteNo = `CN-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const refundDate = d.refundDate ? new Date(d.refundDate) : new Date();

    const creditDoc = await generateCreditNotePdf({
      creditNoteNo,
      job,
      invoice,
      amount: newRefundDec,
      reason: d.reason,
      bankReference: d.bankReference,
      refundDate,
      recordedById: req.user.id,
    });

    const newInvoiceStatus = cumulativeRefund.greaterThanOrEqualTo(invoiceTotal)
      ? 'REFUNDED'
      : 'PARTIALLY_REFUNDED';

    const refund = await prisma.$transaction(async (tx) => {
      const created = await tx.refund.create({
        data: {
          creditNoteNo,
          jobId,
          invoiceId: invoice.id,
          amount: newRefundDec,
          reason: d.reason,
          status: d.status,
          bankReference: d.bankReference || null,
          refundDate,
          recordedById: req.user.id,
          creditNoteDocId: creditDoc.id,
        },
      });

      await tx.invoice.update({
        where: { id: invoice.id },
        data: { status: newInvoiceStatus },
      });

      await tx.auditLog.create({
        data: {
          jobId,
          userId: req.user.id,
          action: 'REFUND_RECORDED',
          details: `BACS Refund ${creditNoteNo} (£${newRefundDec.toFixed(2)}, ${d.status}) recorded on ${invoice.invoiceNumber} -> ${newInvoiceStatus}.`,
        },
      });

      return created;
    });

    if (job.clientEmail && job.clientEmail.includes('@')) {
      const from = process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
      await sendViaProvider({
        from,
        to: [job.clientEmail],
        subject: `Refund Confirmation & Credit Note (${creditNoteNo}) — NJS Property Group`,
        html: `<p>Dear ${job.clientName},</p><p>A bank transfer refund of <strong>£${newRefundDec.toFixed(2)}</strong> (${d.status}) has been recorded for invoice <strong>${invoice.invoiceNumber}</strong> (${job.reference}).</p><p>Credit Note: <strong>${creditNoteNo}</strong>${d.bankReference ? ` | Bank Ref: ${d.bankReference}` : ''}</p>`,
      }).catch(() => {});
    }

    return ApiResponse.created(
      res,
      { refund, invoiceStatus: newInvoiceStatus, creditNoteDocId: creditDoc.id },
      'Bank transfer refund recorded and credit note generated'
    );
  } catch (error) {
    next(error);
  }
};
