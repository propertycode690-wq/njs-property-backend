-- AlterTable
ALTER TABLE `email_logs` ADD COLUMN `providerId` VARCHAR(191) NULL,
    ADD COLUMN `subject` VARCHAR(191) NULL,
    ADD COLUMN `htmlBody` LONGTEXT NULL;
