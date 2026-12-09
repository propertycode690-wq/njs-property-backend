import { Router } from 'express';
import {
  register,
  login,
  getMe,
  updateMe,
  logout,
  changePassword,
  activatePortal,
  forgotPassword,
  resetPassword,
  setupAdmin2fa,
  verifyAdmin2fa,
  sendTwoFactorEmailOtp,
  verifyEmail2faSetup,
  verifyAdmin2faSession,
  getAdmin2faStatus,
  regenerateAdminBackupCodes,
  disableAdmin2fa,
  unlockLoginForEmail,
  logoutOtherSessions,
} from '../controllers/authController.js';
import { verifyJWT, authorizeRoles } from '../middlewares/authMiddleware.js';
import {
  loginRateLimiter,
  registerRateLimiter,
  forgotPasswordRateLimiter,
  tokenActionRateLimiter,
} from '../middlewares/rateLimiter.js';

const router = Router();

router.post('/register', registerRateLimiter, register);
router.post('/login', loginRateLimiter, login);
router.post('/logout', logout);
router.post('/activate', tokenActionRateLimiter, activatePortal);
router.post('/forgot-password', forgotPasswordRateLimiter, forgotPassword);
router.post('/reset-password', tokenActionRateLimiter, resetPassword);
router.get('/me', verifyJWT, getMe);
router.patch('/me', verifyJWT, updateMe);
router.post('/change-password', verifyJWT, changePassword);
router.get('/2fa/status', verifyJWT, authorizeRoles('ADMIN', 'SURVEYOR'), getAdmin2faStatus);
router.post('/2fa/setup', tokenActionRateLimiter, verifyJWT, authorizeRoles('ADMIN', 'SURVEYOR'), setupAdmin2fa);
router.post('/2fa/verify', tokenActionRateLimiter, verifyJWT, authorizeRoles('ADMIN', 'SURVEYOR'), verifyAdmin2fa);
router.post('/2fa/send-email-otp', tokenActionRateLimiter, verifyJWT, authorizeRoles('ADMIN', 'SURVEYOR'), sendTwoFactorEmailOtp);
router.post('/2fa/verify-email-setup', tokenActionRateLimiter, verifyJWT, authorizeRoles('ADMIN', 'SURVEYOR'), verifyEmail2faSetup);
router.post('/2fa/verify-session', tokenActionRateLimiter, verifyJWT, authorizeRoles('ADMIN', 'SURVEYOR'), verifyAdmin2faSession);
router.post('/2fa/backup-codes', tokenActionRateLimiter, verifyJWT, authorizeRoles('ADMIN', 'SURVEYOR'), regenerateAdminBackupCodes);
router.post('/2fa/disable', tokenActionRateLimiter, verifyJWT, authorizeRoles('ADMIN', 'SURVEYOR'), disableAdmin2fa);
router.post('/unlock-account', verifyJWT, authorizeRoles('ADMIN'), unlockLoginForEmail);
router.post('/logout-others', verifyJWT, logoutOtherSessions);

export default router;
