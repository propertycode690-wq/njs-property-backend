-- P75: Remove any 'OFF' override left by P74 so a fresh production database
-- defaults to REQUIRED (via admin2faPolicyService.js when NODE_ENV=production).
-- Local development (NODE_ENV=development) still defaults to OFF in code,
-- or can use scripts/dev_set_admin_2fa_off.js in non-production environments.
DELETE FROM `system_settings`
WHERE `key` = 'admin_2fa_policy' AND `value` = 'OFF';
