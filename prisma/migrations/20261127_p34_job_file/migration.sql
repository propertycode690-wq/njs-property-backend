-- P34: Additive Job File access fields & JobNote table
ALTER TABLE `jobs`
  ADD COLUMN `accessArrangement` VARCHAR(191) NULL,
  ADD COLUMN `keyholderName` VARCHAR(191) NULL,
  ADD COLUMN `keyholderPhone` VARCHAR(191) NULL,
  ADD COLUMN `keyholderEmail` VARCHAR(191) NULL,
  ADD COLUMN `parkingDetails` TEXT NULL,
  ADD COLUMN `clientAccessNote` TEXT NULL;

CREATE TABLE `job_notes` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `jobId` INTEGER NOT NULL,
  `authorId` INTEGER NULL,
  `authorName` VARCHAR(191) NOT NULL,
  `noteType` VARCHAR(24) NOT NULL DEFAULT 'INTERNAL',
  `content` TEXT NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `job_notes_jobId_idx`(`jobId`),
  INDEX `job_notes_authorId_idx`(`authorId`),
  PRIMARY KEY (`id`),
  CONSTRAINT `job_notes_jobId_fkey` FOREIGN KEY (`jobId`) REFERENCES `jobs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `job_notes_authorId_fkey` FOREIGN KEY (`authorId`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
