-- CreateTable
CREATE TABLE `activity_events` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `jobId` INTEGER NULL,
    `leadId` INTEGER NULL,
    `type` VARCHAR(64) NOT NULL,
    `actorType` VARCHAR(24) NOT NULL,
    `actorId` INTEGER NULL,
    `summary` VARCHAR(500) NOT NULL,
    `metadata` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `activity_events_jobId_createdAt_idx`(`jobId`, `createdAt`),
    INDEX `activity_events_leadId_createdAt_idx`(`leadId`, `createdAt`),
    INDEX `activity_events_type_idx`(`type`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
