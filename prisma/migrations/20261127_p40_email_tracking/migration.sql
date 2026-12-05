-- P40: Email tracking fields on email_logs
ALTER TABLE `email_logs`
  ADD COLUMN `leadId` INTEGER NULL,
  ADD COLUMN `provider` VARCHAR(32) NULL,
  ADD COLUMN `deliveredAt` DATETIME(3) NULL,
  ADD COLUMN `openedAt` DATETIME(3) NULL,
  ADD COLUMN `clickedAt` DATETIME(3) NULL,
  ADD COLUMN `bouncedAt` DATETIME(3) NULL,
  ADD COLUMN `complainedAt` DATETIME(3) NULL;

CREATE INDEX `email_logs_leadId_idx` ON `email_logs`(`leadId`);
CREATE INDEX `email_logs_providerId_idx` ON `email_logs`(`providerId`);
CREATE INDEX `email_logs_recipientEmail_idx` ON `email_logs`(`recipientEmail`);
CREATE INDEX `email_logs_status_idx` ON `email_logs`(`status`);
