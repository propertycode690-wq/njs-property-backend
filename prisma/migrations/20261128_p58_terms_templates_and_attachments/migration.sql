-- P58: Additive tables for TermsTemplateVersion and StageEmailAttachment
CREATE TABLE `terms_template_versions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `templateId` VARCHAR(80) NOT NULL,
    `title` VARCHAR(255) NOT NULL,
    `sourceFileName` VARCHAR(255) NOT NULL,
    `sourceFilePath` VARCHAR(500) NOT NULL,
    `fileHash` VARCHAR(64) NOT NULL,
    `versionNumber` INTEGER NOT NULL DEFAULT 1,
    `versionLabel` VARCHAR(64) NOT NULL,
    `effectiveDate` VARCHAR(32) NOT NULL,
    `status` VARCHAR(24) NOT NULL DEFAULT 'DRAFT',
    `contentText` LONGTEXT NOT NULL,
    `contentHtml` LONGTEXT NULL,
    `approvedById` INTEGER NULL,
    `approvedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `terms_template_versions_templateId_status_idx`(`templateId`, `status`),
    INDEX `terms_template_versions_fileHash_idx`(`fileHash`),
    UNIQUE INDEX `terms_template_versions_templateId_versionNumber_key`(`templateId`, `versionNumber`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `stage_email_attachments` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `serviceSlug` VARCHAR(48) NOT NULL,
    `originalName` VARCHAR(255) NOT NULL,
    `storedName` VARCHAR(255) NOT NULL,
    `storagePath` VARCHAR(500) NOT NULL,
    `sizeBytes` INTEGER NOT NULL,
    `mimeType` VARCHAR(100) NOT NULL DEFAULT 'application/pdf',
    `uploadedById` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `stage_email_attachments_serviceSlug_idx`(`serviceSlug`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
