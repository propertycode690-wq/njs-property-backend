-- CreateTable
CREATE TABLE `rate_cards` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `service` VARCHAR(191) NOT NULL,
    `propertyType` VARCHAR(191) NOT NULL DEFAULT 'all',
    `bedroomsMin` INTEGER NOT NULL DEFAULT 1,
    `bedroomsMax` INTEGER NOT NULL DEFAULT 10,
    `valueBandMin` DECIMAL(12, 2) NULL,
    `valueBandMax` DECIMAL(12, 2) NULL,
    `ageBand` VARCHAR(191) NULL DEFAULT 'all',
    `baseFee` DECIMAL(12, 2) NOT NULL,
    `inclusions` TEXT NULL,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `validFrom` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `validTo` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `rate_cards_service_propertyType_active_idx`(`service`, `propertyType`, `active`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `pricing_rules` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `ruleType` VARCHAR(191) NOT NULL,
    `matchValue` VARCHAR(191) NULL,
    `surchargeType` VARCHAR(191) NOT NULL DEFAULT 'FIXED',
    `amount` DECIMAL(12, 2) NOT NULL,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `pricing_rules_ruleType_active_idx`(`ruleType`, `active`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AlterTable
ALTER TABLE `quotes` ADD COLUMN `calculationBreakdown` TEXT NULL,
    ADD COLUMN `rateCardId` INTEGER NULL;

-- CreateIndex
CREATE INDEX `quotes_rateCardId_fkey` ON `quotes`(`rateCardId`);

-- AddForeignKey
ALTER TABLE `quotes` ADD CONSTRAINT `quotes_rateCardId_fkey` FOREIGN KEY (`rateCardId`) REFERENCES `rate_cards`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
