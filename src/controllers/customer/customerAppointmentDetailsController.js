import { prisma } from '../../config/db.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import {
  CUSTOMER_SURVEYOR_SELECT,
  getCustomerOwnerFilter,
  toCustomerSurveyorDTO,
} from '../../utils/dto.js';

/**
 * Customer Menu 5: Appointment Details (/customer/appointment-details)
 */
export const getAppointmentDetails = async (req, res, next) => {
  try {
    const job = await prisma.job.findFirst({
      where: getCustomerOwnerFilter(req.user),
      select: {
        reference: true,
        propertyAddress: true,
        postcode: true,
        serviceType: true,
        inspectionDate: true,
        inspectionTime: true,
        stage: true,
        surveyor: {
          select: CUSTOMER_SURVEYOR_SELECT,
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!job) {
      return ApiResponse.success(res, { appointment: null });
    }

    const appointment = {
      jobReference: job.reference,
      propertyAddress: job.propertyAddress,
      postcode: job.postcode,
      serviceType: job.serviceType,
      inspectionDate: job.inspectionDate,
      inspectionTimeSlot: job.inspectionTime || '10:00 AM - 12:30 PM (Morning Window)',
      status: job.stage === 'QUOTE_ISSUED' ? 'Awaiting Payment & Agreement' : 'Confirmed on RICS Schedule',
      surveyor: toCustomerSurveyorDTO(job.surveyor),
      clientPreparationChecklist: [
        'Ensure loft hatch is accessible and clear of obstructions.',
        'Ensure boiler cupboard and consumer unit (fuse box) are unlocked.',
        'Notify estate agent or vendor of the scheduled inspection window.',
      ],
    };

    return ApiResponse.success(res, { appointment });
  } catch (error) {
    next(error);
  }
};
