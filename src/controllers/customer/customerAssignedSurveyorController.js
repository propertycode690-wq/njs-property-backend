import { prisma } from '../../config/db.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import {
  CUSTOMER_SURVEYOR_SELECT,
  getCustomerOwnerFilter,
  toCustomerSurveyorDTO,
} from '../../utils/dto.js';

/**
 * Customer Menu 6: Assigned Surveyor (/customer/assigned-surveyor)
 */
export const getAssignedSurveyor = async (req, res, next) => {
  try {
    const job = await prisma.job.findFirst({
      where: {
        ...getCustomerOwnerFilter(req.user),
        stage: { in: ['BOOKED', 'INSPECTED', 'DRAFTING', 'QA_REVIEW', 'COMPLETE'] },
      },
      select: {
        reference: true,
        propertyAddress: true,
        surveyor: {
          select: CUSTOMER_SURVEYOR_SELECT,
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!job || !job.surveyor) {
      return ApiResponse.success(res, {
        assignedSurveyor: null,
        message: 'A chartered surveyor will be allocated to your property once booking is confirmed.',
      });
    }

    const surveyorDto = toCustomerSurveyorDTO(job.surveyor);

    const assignedSurveyor = {
      name: surveyorDto.name,
      accreditation: surveyorDto.accreditation,
      verifiedCredential: surveyorDto.verifiedCredential,
      designation: 'Chartered Building & Residential Surveyor',
      jobReference: job.reference,
      propertyAddress: job.propertyAddress,
    };

    return ApiResponse.success(res, { assignedSurveyor });
  } catch (error) {
    next(error);
  }
};
