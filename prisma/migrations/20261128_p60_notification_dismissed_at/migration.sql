-- P60: Add soft-clear dismissedAt column to notifications
ALTER TABLE `notifications`
  ADD COLUMN `dismissedAt` DATETIME(3) NULL,
  ADD INDEX `notifications_dismissedAt_idx`(`dismissedAt`);
