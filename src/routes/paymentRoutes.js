import { Router } from 'express';
import { verifyJWT } from '../middlewares/authMiddleware.js';
import { createPaymentSession } from '../controllers/paymentController.js';

const router = Router();

// Protected Checkout Session endpoint (returns BACS-only notice)
router.post('/create-checkout-session', verifyJWT, createPaymentSession);

export default router;

