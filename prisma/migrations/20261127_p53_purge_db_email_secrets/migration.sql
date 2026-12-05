-- P53: Remove any email provider API keys or fabricated status/verification fields from system_settings.
-- Secrets must live in environment variables only, never in the database.
DELETE FROM `system_settings`
WHERE `key` IN (
  'resend_api_key',
  'smtp_password',
  'email_status',
  'email_last_verified',
  'smtp_status',
  'smtp_last_verified'
);
