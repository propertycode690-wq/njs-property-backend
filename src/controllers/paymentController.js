import { ApiError } from '../utils/ApiError.js';

/**
 * Controller for Payment Endpoints (Bank Transfer / BACS only)
 */
export const createPaymentSession = async (_req, _res, next) => {
  return next(
    ApiError.badRequest('Online card payments are disabled. Please pay via Bank Transfer (BACS) only.')
  );
};

