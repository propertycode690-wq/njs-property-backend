import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/ApiError.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { getCustomerOwnerFilter } from '../../utils/dto.js';

export const requestSurveyorCall = async (req, res, next) => {
  try {
    const jobId = parseInt(req.params.jobId || req.body?.jobId, 10);
    const { customerPhone, preferredTime, notes } = req.body || {};

    if (!jobId || Number.isNaN(jobId)) {
      throw ApiError.badRequest('Valid jobId is required');
    }
    const phone = String(customerPhone || req.user?.phone || '').trim();
    if (!phone) {
      throw ApiError.badRequest('Your contact phone number is required');
    }

    const job = await prisma.job.findFirst({
      where: {
        id: jobId,
        ...getCustomerOwnerFilter(req.user),
      },
    });
    if (!job) {
      throw ApiError.notFound('Survey job not found for this account.');
    }

    const callRequest = await prisma.callRequest.create({
      data: {
        jobId: job.id,
        customerId: req.user.id,
        surveyorId: job.surveyorId || null,
        customerPhone: phone,
        preferredTime: preferredTime ? String(preferredTime).trim() : null,
        notes: notes ? String(notes).trim() : null,
        status: 'PENDING',
      },
      select: {
        id: true,
        jobId: true,
        customerPhone: true,
        preferredTime: true,
        notes: true,
        status: true,
        createdAt: true,
      },
    });

    await prisma.notification.create({
      data: {
        role: 'ADMIN',
        title: `Surveyor Call Request — ${job.reference}`,
        desc: `${req.user.name} requested a call (${phone}${preferredTime ? `, ${preferredTime}` : ''}).`,
        type: 'call',
        link: `/admin/jobs/${job.id}`,
      },
    });

    if (job.surveyorId) {
      await prisma.notification.create({
        data: {
          userId: job.surveyorId,
          role: 'SURVEYOR',
          title: `Client Call Request — ${job.reference}`,
          desc: `${req.user.name} requested a call back on ${phone}.`,
          type: 'call',
          link: `/surveyor/my-jobs/${job.id}`,
        },
      });
    }

    return ApiResponse.created(res, { callRequest }, 'Call request submitted');
  } catch (error) {
    next(error);
  }
};

export const getMyCallRequests = async (req, res, next) => {
  try {
    const callRequests = await prisma.callRequest.findMany({
      where: { customerId: req.user.id },
      select: {
        id: true,
        jobId: true,
        customerPhone: true,
        preferredTime: true,
        notes: true,
        status: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    return ApiResponse.success(res, { callRequests });
  } catch (error) {
    next(error);
  }
};

export const getSurveyorCallRequests = async (req, res, next) => {
  try {
    const callRequests = await prisma.callRequest.findMany({
      where: { surveyorId: req.user.id },
      include: {
        job: { select: { id: true, reference: true, propertyAddress: true, postcode: true } },
        customer: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return ApiResponse.success(res, { callRequests });
  } catch (error) {
    next(error);
  }
};
