import { prisma } from '../../config/db.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import {
  CUSTOMER_JOB_SELECT,
  CUSTOMER_SURVEYOR_SELECT,
  getCustomerOwnerFilter,
  toCustomerJobDTO,
} from '../../utils/dto.js';

/**
 * Customer Menu 3: My Bookings (/customer/my-bookings)
 */
export const getCustomerBookings = async (req, res, next) => {
  try {
    const rawBookings = await prisma.job.findMany({
      where: {
        ...getCustomerOwnerFilter(req.user),
        stage: { in: ['BOOKED', 'INSPECTED', 'DRAFTING', 'QA_REVIEW', 'COMPLETE'] },
      },
      select: {
        ...CUSTOMER_JOB_SELECT,
        surveyor: {
          select: CUSTOMER_SURVEYOR_SELECT,
        },
        invoices: {
          select: {
            id: true,
            invoiceNumber: true,
            jobId: true,
            clientName: true,
            clientEmail: true,
            subtotal: true,
            vatAmount: true,
            total: true,
            status: true,
            paymentMethod: true,
            stripeReceiptUrl: true,
            bacsReference: true,
            paidAt: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        terms: {
          select: {
            id: true,
            reference: true,
            jobId: true,
            clientName: true,
            clientEmail: true,
            documentTitle: true,
            content: true,
            signed: true,
            signatureData: true,
            signedAt: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
      orderBy: { inspectionDate: 'asc' },
    });

    const bookings = rawBookings.map(toCustomerJobDTO);

    return ApiResponse.success(res, { bookings, total: bookings.length });
  } catch (error) {
    next(error);
  }
};
