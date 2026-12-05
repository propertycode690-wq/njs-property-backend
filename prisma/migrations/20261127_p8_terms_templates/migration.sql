-- AlterTable
ALTER TABLE `terms`
    ADD COLUMN `templateId` VARCHAR(191) NULL,
    ADD COLUMN `templateVersion` VARCHAR(191) NULL,
    MODIFY COLUMN `content` LONGTEXT NOT NULL;
