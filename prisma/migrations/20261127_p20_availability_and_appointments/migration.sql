-- AlterTable
ALTER TABLE `surveyor_profiles` ADD COLUMN `qualifications` TEXT NULL;

-- AlterTable
ALTER TABLE `jobs` ADD COLUMN `accessInstructions` TEXT NULL,
    ADD COLUMN `estateAgentEmail` VARCHAR(191) NULL,
    ADD COLUMN `estateAgentName` VARCHAR(191) NULL,
    ADD COLUMN `estateAgentPhone` VARCHAR(191) NULL,
    ADD COLUMN `vendorName` VARCHAR(191) NULL,
    ADD COLUMN `vendorPhone` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `availabilities` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `surveyorId` INTEGER NOT NULL,
    `weekday` INTEGER NOT NULL,
    `startTime` VARCHAR(191) NOT NULL,
    `endTime` VARCHAR(191) NOT NULL,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `availabilities_surveyorId_weekday_idx`(`surveyorId`, `weekday`),
    UNIQUE INDEX `availabilities_surveyorId_weekday_startTime_endTime_key`(`surveyorId`, `weekday`, `startTime`, `endTime`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `time_offs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `surveyorId` INTEGER NOT NULL,
    `from` DATETIME(3) NOT NULL,
    `to` DATETIME(3) NOT NULL,
    `reason` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `time_offs_surveyorId_from_to_idx`(`surveyorId`, `from`, `to`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `appointments` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `jobId` INTEGER NOT NULL,
    `surveyorId` INTEGER NOT NULL,
    `start` DATETIME(3) NOT NULL,
    `end` DATETIME(3) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'SCHEDULED',
    `createdById` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `appointments_jobId_idx`(`jobId`),
    INDEX `appointments_surveyorId_start_end_status_idx`(`surveyorId`, `start`, `end`, `status`),
    UNIQUE INDEX `appointments_surveyorId_start_key`(`surveyorId`, `start`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `email_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `jobId` INTEGER NULL,
    `appointmentId` INTEGER NULL,
    `recipientEmail` VARCHAR(191) NOT NULL,
    `recipientRole` VARCHAR(191) NULL,
    `templateKey` VARCHAR(191) NOT NULL,
    `dedupeKey` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'SENT',
    `errorMessage` TEXT NULL,
    `sentAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `email_logs_dedupeKey_key`(`dedupeKey`),
    INDEX `email_logs_jobId_idx`(`jobId`),
    INDEX `email_logs_appointmentId_idx`(`appointmentId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `availabilities` ADD CONSTRAINT `availabilities_surveyorId_fkey` FOREIGN KEY (`surveyorId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `time_offs` ADD CONSTRAINT `time_offs_surveyorId_fkey` FOREIGN KEY (`surveyorId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `appointments` ADD CONSTRAINT `appointments_jobId_fkey` FOREIGN KEY (`jobId`) REFERENCES `jobs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `appointments` ADD CONSTRAINT `appointments_surveyorId_fkey` FOREIGN KEY (`surveyorId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `appointments` ADD CONSTRAINT `appointments_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
