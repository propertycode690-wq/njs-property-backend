-- CreateTable
CREATE TABLE `call_requests` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `jobId` INTEGER NOT NULL,
    `customerId` INTEGER NOT NULL,
    `surveyorId` INTEGER NULL,
    `customerPhone` VARCHAR(191) NOT NULL,
    `preferredTime` VARCHAR(191) NULL,
    `notes` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'PENDING',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `call_requests_jobId_idx`(`jobId`),
    INDEX `call_requests_surveyorId_status_idx`(`surveyorId`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `call_requests` ADD CONSTRAINT `call_requests_jobId_fkey` FOREIGN KEY (`jobId`) REFERENCES `jobs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `call_requests` ADD CONSTRAINT `call_requests_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `call_requests` ADD CONSTRAINT `call_requests_surveyorId_fkey` FOREIGN KEY (`surveyorId`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
