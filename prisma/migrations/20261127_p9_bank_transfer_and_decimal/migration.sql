-- AlterTable: InvoiceStatus enum + Decimal money columns + reminder tracking
ALTER TABLE `invoices`
    MODIFY COLUMN `subtotal` DECIMAL(12, 2) NOT NULL,
    MODIFY COLUMN `vatAmount` DECIMAL(12, 2) NOT NULL,
    MODIFY COLUMN `total` DECIMAL(12, 2) NOT NULL,
    MODIFY COLUMN `status` ENUM('PENDING', 'CLAIMED', 'PAID', 'CANCELLED', 'REFUNDED') NOT NULL DEFAULT 'PENDING',
    ADD COLUMN `reminderCount` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `lastReminderAt` DATETIME(3) NULL;

-- AlterTable: Quote Decimal money columns & normalize vatRate to percentage (20 instead of 0.20)
ALTER TABLE `quotes`
    MODIFY COLUMN `baseFee` DECIMAL(12, 2) NOT NULL,
    MODIFY COLUMN `vatRate` DECIMAL(5, 2) NOT NULL DEFAULT 20.00,
    MODIFY COLUMN `vatAmount` DECIMAL(12, 2) NOT NULL,
    MODIFY COLUMN `totalAmount` DECIMAL(12, 2) NOT NULL;

UPDATE `quotes` SET `vatRate` = ROUND(`vatRate` * 100, 2) WHERE `vatRate` > 0 AND `vatRate` < 1;

-- CreateTable: payments
CREATE TABLE `payments` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `invoiceId` INTEGER NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `date` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reference` VARCHAR(191) NULL,
    `method` VARCHAR(191) NOT NULL DEFAULT 'BACS_TRANSFER',
    `recordedById` INTEGER NULL,
    `proofDocumentId` INTEGER NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'RECORDED',
    `notes` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `payments_invoiceId_idx`(`invoiceId`),
    INDEX `payments_recordedById_idx`(`recordedById`),
    INDEX `payments_proofDocumentId_idx`(`proofDocumentId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_invoiceId_fkey` FOREIGN KEY (`invoiceId`) REFERENCES `invoices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `payments` ADD CONSTRAINT `payments_recordedById_fkey` FOREIGN KEY (`recordedById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `payments` ADD CONSTRAINT `payments_proofDocumentId_fkey` FOREIGN KEY (`proofDocumentId`) REFERENCES `documents`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
