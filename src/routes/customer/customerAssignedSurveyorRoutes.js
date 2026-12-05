import { Router } from 'express';
import { getAssignedSurveyor } from '../../controllers/customer/customerAssignedSurveyorController.js';
import {
  requestSurveyorCall,
  getMyCallRequests,
} from '../../controllers/customer/customerCallRequestController.js';
import { verifyJWT, authorizeRoles } from '../../middlewares/authMiddleware.js';

const router = Router();

router.use(verifyJWT);
router.use(authorizeRoles('CUSTOMER'));

// Customer Menu 6: Assigned Surveyor & Call Requests
router.get('/', getAssignedSurveyor);
router.get('/call-requests', getMyCallRequests);
router.post('/request-call', requestSurveyorCall);
router.post('/:jobId/request-call', requestSurveyorCall);

export default router;

