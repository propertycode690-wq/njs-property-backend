-- AlterTable
ALTER TABLE `documents` ADD COLUMN `caption` VARCHAR(191) NULL,
    ADD COLUMN `element` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `site_visits` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `jobId` INTEGER NOT NULL,
    `surveyorId` INTEGER NOT NULL,
    `arrivedAt` DATETIME(3) NULL,
    `completedAt` DATETIME(3) NULL,
    `geoLat` DOUBLE NULL,
    `geoLng` DOUBLE NULL,
    `geoConsent` BOOLEAN NOT NULL DEFAULT false,
    `notes` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `site_visits_jobId_key`(`jobId`),
    INDEX `site_visits_surveyorId_idx`(`surveyorId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `survey_notes` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `jobId` INTEGER NOT NULL,
    `surveyorId` INTEGER NOT NULL,
    `section` VARCHAR(191) NOT NULL,
    `text` TEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `survey_notes_jobId_idx`(`jobId`),
    INDEX `survey_notes_surveyorId_idx`(`surveyorId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `site_visits` ADD CONSTRAINT `site_visits_jobId_fkey` FOREIGN KEY (`jobId`) REFERENCES `jobs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `site_visits` ADD CONSTRAINT `site_visits_surveyorId_fkey` FOREIGN KEY (`surveyorId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `survey_notes` ADD CONSTRAINT `survey_notes_jobId_fkey` FOREIGN KEY (`jobId`) REFERENCES `jobs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `survey_notes` ADD CONSTRAINT `survey_notes_surveyorId_fkey` FOREIGN KEY (`surveyorId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
