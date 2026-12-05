-- P37: Quote.importedId, performance indexes, and UserPreference table
ALTER TABLE `quotes`
  ADD COLUMN `importedId` VARCHAR(64) NULL;

CREATE INDEX `quotes_importedId_idx` ON `quotes`(`importedId`);
CREATE INDEX `quotes_status_createdAt_idx` ON `quotes`(`status`, `createdAt`);
CREATE INDEX `quotes_createdAt_idx` ON `quotes`(`createdAt`);

CREATE INDEX `jobs_postcode_idx` ON `jobs`(`postcode`);
CREATE INDEX `jobs_clientName_idx` ON `jobs`(`clientName`);
CREATE INDEX `jobs_createdAt_idx` ON `jobs`(`createdAt`);

CREATE INDEX `leads_postcode_idx` ON `leads`(`postcode`);
CREATE INDEX `leads_clientName_idx` ON `leads`(`clientName`);
CREATE INDEX `leads_createdAt_idx` ON `leads`(`createdAt`);

CREATE TABLE `user_preferences` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `scope` VARCHAR(64) NOT NULL DEFAULT 'QUOTES_TABLE',
  `name` VARCHAR(120) NOT NULL,
  `filtersJson` JSON NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  INDEX `user_preferences_userId_scope_idx`(`userId`, `scope`),
  PRIMARY KEY (`id`),
  CONSTRAINT `user_preferences_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
