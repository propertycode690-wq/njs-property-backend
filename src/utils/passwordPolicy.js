import { ApiError } from './ApiError.js';

const COMMON_PASSWORDS = new Set([
  'password123',
  'password123!',
  '1234567890',
  '12345678901',
  'qwerty1234',
  'qwerty12345',
  'admin12345',
  'letmein123',
  'welcome123',
  'changeme123',
  'iloveyou123',
  'njsproperty123',
]);

/**
 * Validates password strength (min 10 chars, not in common-password list).
 * Throws ApiError.badRequest if invalid.
 */
export const validatePasswordPolicy = (password) => {
  if (typeof password !== 'string' || password.length < 10) {
    throw ApiError.badRequest('Password must be at least 10 characters long.');
  }

  const normalized = password.trim().toLowerCase();
  if (COMMON_PASSWORDS.has(normalized)) {
    throw ApiError.badRequest('Please choose a stronger, less common password.');
  }
};
