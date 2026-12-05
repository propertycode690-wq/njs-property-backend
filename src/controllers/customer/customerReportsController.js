import { prisma } from '../../config/db.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { buildDocumentDownloadUrl } from '../../utils/fileStorage.js';
import {
  CUSTOMER_SURVEYOR_SELECT,
  getCustomerOwnerFilter,
  toCustomerSurveyorDTO,
} from '../../utils/dto.js';

/**
 * Customer Menu 9: My Reports (/customer/reports)
 * Returns ONLY RELEASED final reports belonging to the authenticated customer.
 * Never falls back to trusting legacy Job.reportPdfUrl.
 */
export const getCustomerReports = async (req, res, next) => {
  try {
    const userEmail = (req.user?.email || '').toLowerCase().trim();
    const ownerFilter =
      req.user?.status === 'ACTIVE' && userEmail
        ? {
            OR: [
              { clientId: Number(req.user.id) },
              { clientId: null, clientEmail: userEmail },
            ],
          }
        : getCustomerOwnerFilter(req.user);

    const rawReports = await prisma.job.findMany({
      where: {
        ...ownerFilter,
        stage: 'COMPLETE',
        qaApprovedAt: { not: null },
        OR: [
          {
            reportVersions: {
              some: {
                status: 'RELEASED',
                document: {
                  visibleToCustomer: true,
                  type: 'REPORT_FINAL',
                },
              },
            },
          },
          {
            documents: {
              some: {
                visibleToCustomer: true,
                type: 'REPORT_FINAL',
              },
            },
          },
        ],
      },
      select: {
        id: true,
        reference: true,
        serviceType: true,
        propertyAddress: true,
        postcode: true,
        stage: true,
        inspectionDate: true,
        reportGeneratedAt: true,
        qaApprovedAt: true,
        surveyor: {
          select: CUSTOMER_SURVEYOR_SELECT,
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
            releasedAt: true,
            document: {
              select: { id: true, originalName: true, size: true, createdAt: true },
            },
          },
          orderBy: { version: 'desc' },
          take: 1,
        },
        documents: {
          where: {
            visibleToCustomer: true,
            type: 'REPORT_FINAL',
          },
          select: { id: true, originalName: true, size: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const reports = rawReports.map((r) => {
      const releasedVersion = r.reportVersions?.[0] || null;
      const doc = releasedVersion?.document || r.documents?.[0] || null;
      return {
        id: r.id,
        reference: r.reference,
        serviceType: r.serviceType,
        propertyAddress: r.propertyAddress,
        postcode: r.postcode,
        stage: r.stage,
        inspectionDate: r.inspectionDate,
        reportGeneratedAt: r.reportGeneratedAt,
        qaApprovedAt: r.qaApprovedAt,
        surveyor: toCustomerSurveyorDTO(r.surveyor),
        version: releasedVersion?.version || null,
        releasedAt: releasedVersion?.releasedAt || r.qaApprovedAt,
        documentId: doc ? doc.id : null,
        reportPdfUrl: doc ? buildDocumentDownloadUrl(doc.id) : null,
      };
    });

    return ApiResponse.success(res, { reports, total: reports.length });
  } catch (error) {
    next(error);
  }
};
