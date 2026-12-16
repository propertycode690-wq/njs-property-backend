import { Router } from 'express';
import {
  getTermsToSign,
  executeDigitalSignature,
  downloadSignedTermsPdf,
  getCancellationForm,
  requestCancellationWithin14Days,
} from '../../controllers/customer/customerTermsToSignController.js';
import { verifyJWT, authorizeRoles } from '../../middlewares/authMiddleware.js';

const router = Router();

router.use(verifyJWT);
router.use(authorizeRoles('CUSTOMER', 'ADMIN', 'SUPER_ADMIN'));

// Customer Menu 7: Terms to Sign
router.get('/', getTermsToSign);
router.post('/:id/sign', executeDigitalSignature);
router.get('/:id/pdf', downloadSignedTermsPdf);
router.get('/:id/cancellation-form', getCancellationForm);
router.post('/:id/cancel-within-14-days', requestCancellationWithin14Days);

export default router;

