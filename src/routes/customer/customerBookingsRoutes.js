import { Router } from 'express';
import { getCustomerBookings } from '../../controllers/customer/customerBookingsController.js';
import {
  requestCustomerReschedule,
  requestCustomerCancellation,
  getCustomerChangeRequests,
} from '../../controllers/bookingChangeController.js';
import { verifyJWT, authorizeRoles } from '../../middlewares/authMiddleware.js';

const router = Router();

router.use(verifyJWT);
router.use(authorizeRoles('CUSTOMER'));

// Customer Menu 3: My Bookings
router.get('/', getCustomerBookings);
router.get('/change-requests', getCustomerChangeRequests);
router.post('/:jobId/request-reschedule', requestCustomerReschedule);
router.post('/:jobId/request-cancellation', requestCustomerCancellation);

export default router;

