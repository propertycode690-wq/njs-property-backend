-- P79: Remove admin_2fa_policy setting row (admin 2FA feature removed; user columns kept intact for zero data loss)
DELETE FROM `system_settings` WHERE `key` = 'admin_2fa_policy';
