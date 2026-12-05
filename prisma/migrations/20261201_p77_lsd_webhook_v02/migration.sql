-- P77: Local Surveyors Direct Webhook v0.2 additive schema changes
ALTER TABLE `leads`
  MODIFY `clientEmail` VARCHAR(191) NULL,
  ADD COLUMN `notes` TEXT NULL,
  ADD COLUMN `needsPropertyDetails` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `isTestLead` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `lsdDuplicate` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `lsdDuff` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `possibleDuplicateLeadId` INTEGER NULL;

CREATE TABLE `lead_source_data` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `leadId` INTEGER NOT NULL,
  `role` VARCHAR(100) NULL,
  `business` VARCHAR(255) NULL,
  `businessPostcode` VARCHAR(32) NULL,
  `account` VARCHAR(64) NULL,
  `lsdCreatedAt` DATETIME(3) NULL,
  `lsdEstimate` DECIMAL(12, 2) NULL,
  `lsdEstimate2` DECIMAL(12, 2) NULL,
  `disbursements` JSON NULL,
  `lsdFee` DECIMAL(12, 2) NULL,
  `duff` BOOLEAN NOT NULL DEFAULT false,
  `duplicate` BOOLEAN NOT NULL DEFAULT false,
  `ranking` INTEGER NULL,
  `freeholdLeasehold` VARCHAR(32) NULL,
  `bedrooms` INTEGER NULL,
  `estimatedPrice` DECIMAL(14, 2) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `lead_source_data_leadId_key`(`leadId`),
  PRIMARY KEY (`id`),
  CONSTRAINT `lead_source_data_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `lead_webhook_logs` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `source` VARCHAR(64) NOT NULL DEFAULT 'Local Surveyors Direct',
  `externalRef` VARCHAR(128) NULL,
  `leadId` INTEGER NULL,
  `headersJson` JSON NULL,
  `rawBody` LONGTEXT NOT NULL,
  `receivedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `processingResult` VARCHAR(32) NOT NULL,
  `errorMessage` TEXT NULL,
  `reprocessedAt` DATETIME(3) NULL,
  INDEX `lead_webhook_logs_source_receivedAt_idx`(`source`, `receivedAt`),
  INDEX `lead_webhook_logs_processingResult_idx`(`processingResult`),
  INDEX `lead_webhook_logs_leadId_idx`(`leadId`),
  PRIMARY KEY (`id`),
  CONSTRAINT `lead_webhook_logs_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
