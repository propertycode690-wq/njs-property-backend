-- AlterTable
ALTER TABLE `users`
  ADD COLUMN `twoFactorMethod` VARCHAR(16) NOT NULL DEFAULT 'TOTP',
  ADD COLUMN `twoFactorEmailOtpHash` VARCHAR(128) NULL,
  ADD COLUMN `twoFactorEmailOtpExpiresAt` DATETIME(3) NULL;
