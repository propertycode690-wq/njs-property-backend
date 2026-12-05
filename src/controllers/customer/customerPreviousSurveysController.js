import { prisma } from '../../config/db.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { buildDocumentDownloadUrl } from '../../utils/fileStorage.js';
import {
  CUSTOMER_SURVEYOR_SELECT,
  getCustomerOwnerFilter,
  toCustomerSurveyorDTO,
} from '../../utils/dto.js';

/**
 * Customer Menu 14: Previous Surveys (/customer/previous-surveys)
 * Past Inspection History & Archived Released Reports
 */
export const getPreviousSurveys = async (req, res, next) => {
  try {
    const userId = req.user?.id ? Number(req.user.id) : null;

    if (!userId) {
      return ApiResponse.success(res, { previousSurveys: [], total: 0 });
    }

    const previousSurveys = await prisma.job.findMany({
      where: {
        ...getCustomerOwnerFilter(req.user),
        stage: 'COMPLETE',
      },
      select: {
        id: true,
        reference: true,
        serviceType: true,
        propertyAddress: true,
        postcode: true,
        inspectionDate: true,
        reportGeneratedAt: true,
        surveyor: {
          select: CUSTOMER_SURVEYOR_SELECT,
        },
        invoices: {
          select: { invoiceNumber: true, total: true, status: true, paidAt: true },
        },
        reportVersions: {
          where: {
            status: 'RELEASED',
            document: {
              visibleToCustomer: true,
              type: 'REPORT_FINAL',
            },
          },
          select: {
            id: true,
            version: true,
            document: { select: { id: true } },
          },
          orderBy: { version: 'desc' },
          take: 1,
        },
      },
      orderBy: { inspectionDate: 'desc' },
    });

    const formatted = previousSurveys.map((s) => {
      const releasedDoc = s.reportVersions?.[0]?.document || null;
      return {
        ...s,
        surveyor: toCustomerSurveyorDTO(s.surveyor),
        documentId: releasedDoc ? releasedDoc.id : null,
        reportPdfUrl: releasedDoc ? buildDocumentDownloadUrl(releasedDoc.id) : null,
      };
    });

    return ApiResponse.success(res, {
      previousSurveys: formatted,
      total: formatted.length,
    });
  } catch (error) {
    next(error);
  }
};
