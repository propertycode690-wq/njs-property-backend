-- P38: SurveyBooker Historical Data Importer (ImportBatch, externalSource/externalRef, isHistorical, needsReview)
ALTER TABLE `companies`
  ADD COLUMN `importBatchId` INTEGER NULL;

ALTER TABLE `leads`
  ADD COLUMN `externalSource` VARCHAR(64) NULL,
  ADD COLUMN `isHistorical` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `importBatchId` INTEGER NULL,
  ADD COLUMN `needsReview` BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX `leads_externalSource_externalRef_key` ON `leads`(`externalSource`, `externalRef`);
CREATE INDEX `leads_importBatchId_idx` ON `leads`(`importBatchId`);
CREATE INDEX `leads_isHistorical_idx` ON `leads`(`isHistorical`);

ALTER TABLE `jobs`
  ADD COLUMN `externalSource` VARCHAR(64) NULL,
  ADD COLUMN `externalRef` VARCHAR(128) NULL,
  ADD COLUMN `isHistorical` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `importBatchId` INTEGER NULL,
  ADD COLUMN `needsReview` BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX `jobs_externalSource_externalRef_key` ON `jobs`(`externalSource`, `externalRef`);
CREATE INDEX `jobs_importBatchId_idx` ON `jobs`(`importBatchId`);
CREATE INDEX `jobs_isHistorical_idx` ON `jobs`(`isHistorical`);

ALTER TABLE `quotes`
  ADD COLUMN `externalSource` VARCHAR(64) NULL,
  ADD COLUMN `externalRef` VARCHAR(128) NULL,
  ADD COLUMN `isHistorical` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `importBatchId` INTEGER NULL,
  ADD COLUMN `needsReview` BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX `quotes_externalSource_externalRef_key` ON `quotes`(`externalSource`, `externalRef`);
CREATE INDEX `quotes_importBatchId_idx` ON `quotes`(`importBatchId`);
CREATE INDEX `quotes_isHistorical_idx` ON `quotes`(`isHistorical`);

ALTER TABLE `contacts`
  ADD COLUMN `importBatchId` INTEGER NULL;

ALTER TABLE `properties`
  ADD COLUMN `importBatchId` INTEGER NULL;

CREATE TABLE `import_batches` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `fileName` VARCHAR(191) NOT NULL,
  `source` VARCHAR(64) NOT NULL DEFAULT 'SurveyBooker',
  `totalRows` INTEGER NOT NULL DEFAULT 0,
  `insertedCount` INTEGER NOT NULL DEFAULT 0,
  `skippedCount` INTEGER NOT NULL DEFAULT 0,
  `warningCount` INTEGER NOT NULL DEFAULT 0,
  `status` VARCHAR(32) NOT NULL DEFAULT 'RUNNING',
  `createdBy` VARCHAR(191) NULL,
  `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `finishedAt` DATETIME(3) NULL,
  `notes` TEXT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
