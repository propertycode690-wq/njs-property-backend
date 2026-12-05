import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * GET /api/v1/users-and-roles/:id/gdpr-export
 * Admin-only export of a customer's personal data + AuditLog access record.
 */
export const exportCustomerData = async (req, res, next) => {
  try {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      throw ApiError.badRequest('Invalid user ID');
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        status: true,
        createdAt: true,
      },
    });
    if (!user) throw ApiError.notFound('User not found');

    const [jobs, invoices, messages] = await Promise.all([
      prisma.job.findMany({
        where: { clientId: userId },
        select: {
          id: true,
          reference: true,
          serviceType: true,
          propertyAddress: true,
          postcode: true,
          stage: true,
          createdAt: true,
        },
      }),
      prisma.invoice.findMany({
        where: { job: { clientId: userId } },
        select: { id: true, invoiceNumber: true, total: true, status: true, createdAt: true },
      }),
      prisma.message.findMany({
        where: { senderId: userId },
        select: { id: true, jobId: true, content: true, createdAt: true },
      }),
    ]);

    await prisma.auditLog.create({
      data: {
        userId: req.user.id,
        action: 'GDPR_DATA_EXPORT',
        details: `Admin ${req.user.email} exported personal data for user #${userId}`,
      },
    });

    return res.status(200).json({
      success: true,
      data: {
        exportedAt: new Date().toISOString(),
        user,
        jobs,
        invoices,
        messages,
      },
    });
  } catch (err) {
    return next(err);
  }
};

/**
 * POST /api/v1/users-and-roles/:id/gdpr-anonymise
 * Admin-only soft-anonymisation: scrubs PII while preserving statutory invoice/job records.
 */
export const anonymiseCustomerData = async (req, res, next) => {
  try {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      throw ApiError.badRequest('Invalid user ID');
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw ApiError.notFound('User not found');
    if (user.role === 'ADMIN') {
      throw ApiError.badRequest('Cannot anonymise an ADMIN account.');
    }

    const redactedEmail = `anonymised-${userId}@redacted.local`;
    const redactedName = `Anonymised Client #${userId}`;

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          name: redactedName,
          email: redactedEmail,
          phone: null,
          status: 'INACTIVE',
        },
      });

      await tx.job.updateMany({
        where: { clientId: userId },
        data: {
          clientName: redactedName,
          clientEmail: redactedEmail,
          clientPhone: null,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: req.user.id,
          action: 'GDPR_DATA_ANONYMISE',
          details: `Admin ${req.user.email} soft-anonymised PII for user #${userId} (financial invoices retained)`,
        },
      });
    });

    return res.status(200).json({
      success: true,
      message: `Customer #${userId} personal data soft-anonymised; statutory financial records preserved.`,
    });
  } catch (err) {
    return next(err);
  }
};
