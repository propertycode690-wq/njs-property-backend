import { z } from 'zod';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import {
  getAvailableSlots,
  bookAppointmentAtomic,
  getEligibleSurveyors,
  getSchedulingSettings,
} from '../services/availabilityService.js';
import { formatLondonDate, formatLondonTime, londonLocalToUtc, addLondonDays } from '../utils/londonTime.js';
import { clearHistoryCache } from '../services/dashboardHistoryService.js';
import { sendInspectionBookedEmail } from '../services/emailService.js';

const bookSchema = z.object({
  jobId: z.coerce.number().int().positive(),
  surveyorId: z.coerce.number().int().positive(),
  start: z.string().min(10),
  end: z.string().min(10),
  estateAgentName: z.string().trim().max(160).optional(),
  estateAgentPhone: z.string().trim().max(64).optional(),
  estateAgentEmail: z.string().trim().max(160).optional(),
  vendorName: z.string().trim().max(160).optional(),
  vendorPhone: z.string().trim().max(64).optional(),
  accessInstructions: z.string().trim().max(2000).optional(),
});

export const getSlots = async (req, res, next) => {
  try {
    const postcode = String(req.query.postcode || '').trim().toUpperCase();
    const service = String(req.query.service || '').trim();
    const today = formatLondonDate(new Date());
    const from = String(req.query.from || today).slice(0, 10);
    const to = String(req.query.to || addLondonDays(from, 14)).slice(0, 10);

    if (!postcode) {
      throw ApiError.badRequest('postcode query parameter is required');
    }

    const slots = await getAvailableSlots({ postcode, service, from, to });
    return ApiResponse.success(res, { slots, total: slots.length, timezone: 'Europe/London' });
  } catch (error) {
    next(error);
  }
};

export const postBookSlot = async (req, res, next) => {
  try {
    const parsed = bookSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues[0]?.message || 'Invalid booking request');
    }
    const d = parsed.data;

    const job = await prisma.job.findUnique({
      where: { id: d.jobId },
      include: { invoices: true, terms: true },
    });
    if (!job) throw ApiError.notFound(`Job #${d.jobId} not found`);

    // Ownership & payment verification for CUSTOMER role
    if (req.user.role === 'CUSTOMER') {
      const userEmail = (req.user.email || '').toLowerCase().trim();
      const ownsJob =
        job.clientId === req.user.id ||
        (job.clientEmail && job.clientEmail.toLowerCase().trim() === userEmail);
      if (!ownsJob) {
        throw ApiError.notFound(`Job #${d.jobId} not found`);
      }
      const hasPaidInvoice = job.invoices.some((inv) => inv.status === 'PAID');
      if (!hasPaidInvoice) {
        throw ApiError.badRequest('Payment must be verified before booking a survey appointment.');
      }
    }

    const result = await bookAppointmentAtomic({
      jobId: job.id,
      surveyorId: d.surveyorId,
      start: d.start,
      end: d.end,
      createdById: req.user.id,
      accessDetails: {
        estateAgentName: d.estateAgentName,
        estateAgentPhone: d.estateAgentPhone,
        estateAgentEmail: d.estateAgentEmail,
        vendorName: d.vendorName,
        vendorPhone: d.vendorPhone,
        accessInstructions: d.accessInstructions,
      },
    });

    return ApiResponse.created(
      res,
      {
        appointment: result.appointment,
        jobReference: result.job.reference,
        stage: result.job.stage,
        surveyorName: result.surveyor.name,
      },
      'Appointment booked successfully'
    );
  } catch (error) {
    next(error);
  }
};

export const getAdminDiary = async (req, res, next) => {
  try {
    const today = formatLondonDate(new Date());
    const from = String(req.query.from || today).slice(0, 10);
    const to = String(req.query.to || addLondonDays(from, 6)).slice(0, 10);
    const startUtc = londonLocalToUtc(from, '00:00');
    const endUtc = londonLocalToUtc(addLondonDays(to, 1), '00:00');

    const filterSurveyorId = req.query.surveyorId ? parseInt(req.query.surveyorId, 10) : null;
    const filterService = req.query.service ? String(req.query.service).trim() : '';
    const filterStatus = req.query.status ? String(req.query.status).trim().toUpperCase() : '';

    const apptWhere = {
      start: { lt: endUtc },
      end: { gt: startUtc },
      ...(filterSurveyorId ? { surveyorId: filterSurveyorId } : {}),
      ...(filterStatus ? { status: filterStatus } : { status: { not: 'CANCELLED' } }),
      ...(filterService ? { job: { serviceType: filterService } } : {}),
    };

    const [surveyors, appointments, timeOffs, availabilities, unscheduledJobs, approvalSetting] = await Promise.all([
      prisma.user.findMany({
        where: { role: 'SURVEYOR', status: 'ACTIVE' },
        select: { id: true, name: true, email: true, surveyorProfile: true },
        orderBy: { name: 'asc' },
      }),
      prisma.appointment.findMany({
        where: apptWhere,
        include: {
          job: {
            select: {
              id: true,
              reference: true,
              propertyAddress: true,
              postcode: true,
              serviceType: true,
              clientName: true,
              stage: true,
            },
          },
          surveyor: { select: { id: true, name: true } },
        },
        orderBy: { start: 'asc' },
        take: 600,
      }),
      prisma.timeOff.findMany({
        where: {
          from: { lt: endUtc },
          to: { gt: startUtc },
          ...(filterSurveyorId ? { surveyorId: filterSurveyorId } : {}),
        },
        include: { surveyor: { select: { id: true, name: true } } },
        orderBy: { from: 'asc' },
      }),
      prisma.availability.findMany({
        where: {
          active: true,
          ...(filterSurveyorId ? { surveyorId: filterSurveyorId } : {}),
        },
        orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
      }),
      prisma.job.findMany({
        where: {
          stage: { in: ['TERMS_SIGNED', 'PAID'] },
          appointments: { none: { status: 'SCHEDULED' } },
          ...(filterSurveyorId ? { surveyorId: filterSurveyorId } : {}),
          ...(filterService ? { serviceType: filterService } : {}),
        },
        select: {
          id: true,
          reference: true,
          propertyAddress: true,
          postcode: true,
          serviceType: true,
          stage: true,
          clientName: true,
          surveyorId: true,
          updatedAt: true,
        },
        orderBy: { updatedAt: 'desc' },
        take: 200,
      }),
      prisma.systemSetting.findUnique({ where: { key: 'time_off_requires_approval' } }).catch(() => null),
    ]);

    // Detect any overlapping appointments or time-off conflicts in the visible range
    const conflictSet = new Set();
    for (let i = 0; i < appointments.length; i += 1) {
      const a = appointments[i];
      if (a.status !== 'SCHEDULED') continue;
      for (const t of timeOffs) {
        if (t.surveyorId === a.surveyorId && new Date(t.from) < new Date(a.end) && new Date(t.to) > new Date(a.start)) {
          conflictSet.add(a.id);
        }
      }
      for (let j = i + 1; j < appointments.length; j += 1) {
        const b = appointments[j];
        if (b.status !== 'SCHEDULED' || b.surveyorId !== a.surveyorId) continue;
        if (new Date(a.start) < new Date(b.end) && new Date(a.end) > new Date(b.start)) {
          conflictSet.add(a.id);
          conflictSet.add(b.id);
        }
      }
    }

    const services = Array.from(
      new Set([
        ...appointments.map((a) => a.job?.serviceType).filter(Boolean),
        ...unscheduledJobs.map((j) => j.serviceType).filter(Boolean),
      ])
    ).sort();

    return ApiResponse.success(res, {
      from,
      to,
      timezone: 'Europe/London',
      surveyors,
      appointments,
      timeOffs,
      availabilities,
      unscheduledJobs,
      conflictIds: Array.from(conflictSet),
      services,
      timeOffRequiresApproval: String(approvalSetting?.value || '').toLowerCase() === 'true',
    });
  } catch (error) {
    next(error);
  }
};

export const rescheduleAppointment = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { start, end, surveyorId } = req.body || {};
    const existing = await prisma.appointment.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Appointment not found');

    const targetSurveyorId = surveyorId ? parseInt(surveyorId, 10) : existing.surveyorId;
    const startDt = new Date(start);
    const endDt = new Date(end);
    if (Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime()) || endDt <= startDt) {
      throw ApiError.badRequest('Valid start and end timestamps are required');
    }

    const { travelBufferMinutes } = await getSchedulingSettings();
    const bufferMs = travelBufferMinutes * 60 * 1000;
    const bufferedStart = new Date(startDt.getTime() - bufferMs);
    const bufferedEnd = new Date(endDt.getTime() + bufferMs);

    const updated = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM surveyor_profiles WHERE userId = ${targetSurveyorId} FOR UPDATE`;

      const timeOffConflict = await tx.timeOff.findFirst({
        where: { surveyorId: targetSurveyorId, from: { lt: endDt }, to: { gt: startDt } },
      });
      if (timeOffConflict) {
        throw ApiError.conflict('Surveyor is on time off during the requested slot.');
      }

      const overlap = await tx.appointment.findFirst({
        where: {
          id: { not: id },
          surveyorId: targetSurveyorId,
          status: 'SCHEDULED',
          start: { lt: bufferedEnd },
          end: { gt: bufferedStart },
        },
      });
      if (overlap) {
        throw ApiError.conflict('Requested reschedule slot overlaps another appointment.');
      }

      const appt = await tx.appointment.update({
        where: { id },
        data: { surveyorId: targetSurveyorId, start: startDt, end: endDt },
      });

      const timeRange = `${formatLondonTime(startDt)} - ${formatLondonTime(endDt)}`;
      await tx.job.update({
        where: { id: existing.jobId },
        data: { surveyorId: targetSurveyorId, inspectionDate: startDt, inspectionTime: timeRange },
      });

      await tx.auditLog.create({
        data: {
          jobId: existing.jobId,
          userId: req.user.id,
          action: 'APPOINTMENT_RESCHEDULED',
          details: `Appointment #${id} rescheduled to ${formatLondonDate(startDt)} ${timeRange} (Europe/London).`,
        },
      });

      return appt;
    });

    clearHistoryCache();

    // Send reschedule confirmation email & in-app notification (non-blocking)
    try {
      const [jobInfo, srvInfo] = await Promise.all([
        prisma.job.findUnique({ where: { id: existing.jobId } }),
        prisma.user.findUnique({ where: { id: targetSurveyorId }, select: { id: true, name: true } }),
      ]);
      const timeRange = `${formatLondonTime(startDt)} - ${formatLondonTime(endDt)}`;
      if (jobInfo?.clientEmail && jobInfo.clientEmail.includes('@')) {
        await sendInspectionBookedEmail({
          to: jobInfo.clientEmail,
          clientName: jobInfo.clientName || 'Valued Client',
          jobRef: jobInfo.reference,
          jobId: jobInfo.id,
          propertyAddress: jobInfo.propertyAddress || 'Subject Property',
          surveyType: jobInfo.serviceType || 'RICS Property Survey',
          inspectionDate: formatLondonDate(startDt),
          inspectionTime: timeRange,
          surveyorName: srvInfo?.name || 'RICS Chartered Surveyor',
        }).catch(() => {});
      }
      if (jobInfo?.clientId) {
        await prisma.notification
          .create({
            data: {
              userId: jobInfo.clientId,
              role: 'CUSTOMER',
              title: 'Inspection Appointment Rescheduled',
              desc: `Your inspection for ${jobInfo.propertyAddress} is now scheduled for ${formatLondonDate(startDt)} (${timeRange}).`,
              type: 'INSPECTION',
              link: '/customer/appointment-details',
            },
          })
          .catch(() => {});
      }
    } catch {
      // non-blocking
    }

    return ApiResponse.success(res, { appointment: updated }, 'Appointment rescheduled');
  } catch (error) {
    next(error);
  }
};

export const getMyScheduleConfig = async (req, res, next) => {
  try {
    const surveyorId = req.user.role === 'ADMIN' && req.query.surveyorId
      ? parseInt(req.query.surveyorId, 10)
      : req.user.id;

    const [availabilities, timeOffs] = await Promise.all([
      prisma.availability.findMany({ where: { surveyorId }, orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }] }),
      prisma.timeOff.findMany({ where: { surveyorId }, orderBy: { from: 'asc' } }),
    ]);

    return ApiResponse.success(res, { availabilities, timeOffs });
  } catch (error) {
    next(error);
  }
};

export const addAvailabilityWindow = async (req, res, next) => {
  try {
    const surveyorId = req.user.role === 'ADMIN' && req.body.surveyorId
      ? parseInt(req.body.surveyorId, 10)
      : req.user.id;
    const { weekday, startTime, endTime } = req.body || {};

    const availability = await prisma.availability.create({
      data: {
        surveyorId,
        weekday: parseInt(weekday, 10),
        startTime: String(startTime),
        endTime: String(endTime),
        active: true,
      },
    });
    return ApiResponse.created(res, { availability }, 'Availability window added');
  } catch (error) {
    next(error);
  }
};

export const deleteAvailabilityWindow = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.availability.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Availability window not found');
    if (req.user.role !== 'ADMIN' && existing.surveyorId !== req.user.id) {
      throw ApiError.forbidden('Not authorized');
    }
    await prisma.availability.delete({ where: { id } });
    return ApiResponse.success(res, { id }, 'Availability window deleted');
  } catch (error) {
    next(error);
  }
};

export const addTimeOff = async (req, res, next) => {
  try {
    const surveyorId = req.user.role === 'ADMIN' && req.body.surveyorId
      ? parseInt(req.body.surveyorId, 10)
      : req.user.id;
    const { from, to, reason } = req.body || {};
    let resolvedReason = reason || null;
    if (req.user.role === 'SURVEYOR') {
      const approvalSetting = await prisma.systemSetting
        .findUnique({ where: { key: 'time_off_requires_approval' } })
        .catch(() => null);
      if (String(approvalSetting?.value || '').toLowerCase() === 'true') {
        resolvedReason = `[PENDING APPROVAL] ${resolvedReason || 'Requested day off'}`;
      }
    }
    const timeOff = await prisma.timeOff.create({
      data: {
        surveyorId,
        from: new Date(from),
        to: new Date(to),
        reason: resolvedReason,
      },
    });
    clearHistoryCache();
    return ApiResponse.created(res, { timeOff }, 'Time off recorded');
  } catch (error) {
    next(error);
  }
};

export const deleteTimeOff = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.timeOff.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Time off record not found');
    if (req.user.role !== 'ADMIN' && existing.surveyorId !== req.user.id) {
      throw ApiError.forbidden('Not authorized');
    }
    await prisma.timeOff.delete({ where: { id } });
    return ApiResponse.success(res, { id }, 'Time off deleted');
  } catch (error) {
    next(error);
  }
};
