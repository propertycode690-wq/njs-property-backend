-- AlterTable
ALTER TABLE `jobs` ADD COLUMN `cancelled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `cancelledAt` DATETIME(3) NULL,
    ADD COLUMN `cancellationReason` TEXT NULL,
    ADD COLUMN `cancelledById` INTEGER NULL;

-- AlterTable
ALTER TABLE `invoices` MODIFY COLUMN `status` ENUM('PENDING', 'CLAIMED', 'PAID', 'CANCELLED', 'PARTIALLY_REFUNDED', 'REFUNDED') NOT NULL DEFAULT 'PENDING';

-- AlterTable
ALTER TABLE `documents` MODIFY COLUMN `type` ENUM('REPORT_DRAFT', 'REPORT_FINAL', 'INVOICE', 'RECEIPT', 'CREDIT_NOTE', 'SIGNED_TERMS', 'SITE_PHOTO', 'PAYMENT_PROOF', 'MESSAGE_ATTACHMENT') NOT NULL;

-- CreateTable
CREATE TABLE `booking_change_requests` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `jobId` INTEGER NOT NULL,
    `appointmentId` INTEGER NULL,
    `customerId` INTEGER NOT NULL,
    `requestType` VARCHAR(191) NOT NULL,
    `reason` TEXT NOT NULL,
    `preferredDate` VARCHAR(191) NULL,
    `preferredTime` VARCHAR(191) NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'PENDING',
    `reviewedById` INTEGER NULL,
    `reviewedAt` DATETIME(3) NULL,
    `adminNotes` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `booking_change_requests_jobId_status_idx`(`jobId`, `status`),
    INDEX `booking_change_requests_customerId_idx`(`customerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `refunds` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `creditNoteNo` VARCHAR(191) NOT NULL,
    `jobId` INTEGER NOT NULL,
    `invoiceId` INTEGER NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `reason` TEXT NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'PENDING',
    `bankReference` VARCHAR(191) NULL,
    `refundDate` DATETIME(3) NULL,
    `recordedById` INTEGER NOT NULL,
    `creditNoteDocId` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `refunds_creditNoteNo_key`(`creditNoteNo`),
    INDEX `refunds_jobId_idx`(`jobId`),
    INDEX `refunds_invoiceId_idx`(`invoiceId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `booking_change_requests` ADD CONSTRAINT `booking_change_requests_jobId_fkey` FOREIGN KEY (`jobId`) REFERENCES `jobs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `booking_change_requests` ADD CONSTRAINT `booking_change_requests_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `booking_change_requests` ADD CONSTRAINT `booking_change_requests_reviewedById_fkey` FOREIGN KEY (`reviewedById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `refunds` ADD CONSTRAINT `refunds_jobId_fkey` FOREIGN KEY (`jobId`) REFERENCES `jobs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `refunds` ADD CONSTRAINT `refunds_invoiceId_fkey` FOREIGN KEY (`invoiceId`) REFERENCES `invoices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `refunds` ADD CONSTRAINT `refunds_recordedById_fkey` FOREIGN KEY (`recordedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
