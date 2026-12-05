-- P36: Contacts, Properties, Company.type, and Job links
ALTER TABLE `companies`
  ADD COLUMN `type` VARCHAR(32) NOT NULL DEFAULT 'AGENCY';

CREATE TABLE `contacts` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(191) NOT NULL,
  `email` VARCHAR(191) NULL,
  `phone` VARCHAR(191) NULL,
  `type` VARCHAR(32) NOT NULL DEFAULT 'CLIENT',
  `companyId` INTEGER NULL,
  `notes` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  INDEX `contacts_email_idx`(`email`),
  INDEX `contacts_name_idx`(`name`),
  INDEX `contacts_companyId_idx`(`companyId`),
  PRIMARY KEY (`id`),
  CONSTRAINT `contacts_companyId_fkey` FOREIGN KEY (`companyId`) REFERENCES `companies`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `properties` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `addressLine1` VARCHAR(191) NOT NULL,
  `addressLine2` VARCHAR(191) NULL,
  `town` VARCHAR(191) NULL,
  `postcode` VARCHAR(16) NOT NULL,
  `uprn` VARCHAR(32) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  INDEX `properties_postcode_idx`(`postcode`),
  INDEX `properties_addressLine1_idx`(`addressLine1`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `jobs`
  ADD COLUMN `propertyId` INTEGER NULL,
  ADD COLUMN `contactId` INTEGER NULL,
  ADD COLUMN `agentCompanyId` INTEGER NULL,
  ADD COLUMN `agentContactId` INTEGER NULL;

CREATE INDEX `jobs_propertyId_idx` ON `jobs`(`propertyId`);
CREATE INDEX `jobs_contactId_idx` ON `jobs`(`contactId`);
CREATE INDEX `jobs_agentCompanyId_idx` ON `jobs`(`agentCompanyId`);
CREATE INDEX `jobs_agentContactId_idx` ON `jobs`(`agentContactId`);

ALTER TABLE `jobs`
  ADD CONSTRAINT `jobs_propertyId_fkey` FOREIGN KEY (`propertyId`) REFERENCES `properties`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT `jobs_contactId_fkey` FOREIGN KEY (`contactId`) REFERENCES `contacts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT `jobs_agentCompanyId_fkey` FOREIGN KEY (`agentCompanyId`) REFERENCES `companies`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT `jobs_agentContactId_fkey` FOREIGN KEY (`agentContactId`) REFERENCES `contacts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
