-- P35: Track when an admin first views a Lead
ALTER TABLE `leads`
  ADD COLUMN `viewedAt` DATETIME(3) NULL,
  ADD COLUMN `viewedById` INTEGER NULL;

CREATE INDEX `leads_viewedAt_idx` ON `leads`(`viewedAt`);
