-- P42: Admin OWNER/STAFF RBAC, 2FA backup codes, mandatory 2FA flag, and login IP tracking
ALTER TABLE `users`
  ADD COLUMN `adminLevel` VARCHAR(16) NOT NULL DEFAULT 'OWNER',
  ADD COLUMN `twoFactorBackupCodes` TEXT NULL,
  ADD COLUMN `require2faSetup` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `lastLoginIp` VARCHAR(64) NULL,
  ADD COLUMN `lastLoginUserAgent` VARCHAR(255) NULL;
