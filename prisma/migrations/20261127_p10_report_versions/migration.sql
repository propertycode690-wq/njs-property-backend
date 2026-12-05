-- CreateTable: report_versions
CREATE TABLE `report_versions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `jobId` INTEGER NOT NULL,
    `version` INTEGER NOT NULL,
    `documentId` INTEGER NOT NULL,
    `status` ENUM('DRAFT', 'SUBMITTED', 'QA_REJECTED', 'QA_APPROVED', 'RELEASED') NOT NULL DEFAULT 'SUBMITTED',
    `submittedById` INTEGER NULL,
    `reviewedById` INTEGER NULL,
    `reviewNotes` TEXT NULL,
    `submittedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reviewedAt` DATETIME(3) NULL,
    `releasedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `report_versions_jobId_version_key`(`jobId`, `version`),
    INDEX `report_versions_jobId_idx`(`jobId`),
    INDEX `report_versions_documentId_idx`(`documentId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `report_versions` ADD CONSTRAINT `report_versions_jobId_fkey` FOREIGN KEY (`jobId`) REFERENCES `jobs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `report_versions` ADD CONSTRAINT `report_versions_documentId_fkey` FOREIGN KEY (`documentId`) REFERENCES `documents`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `report_versions` ADD CONSTRAINT `report_versions_submittedById_fkey` FOREIGN KEY (`submittedById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `report_versions` ADD CONSTRAINT `report_versions_reviewedById_fkey` FOREIGN KEY (`reviewedById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
