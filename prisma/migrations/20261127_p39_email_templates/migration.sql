-- P39: Editable Two-Stage Email Templates
CREATE TABLE `email_templates` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `stageKey` VARCHAR(64) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `subject` VARCHAR(255) NOT NULL,
  `bodyHtml` LONGTEXT NOT NULL,
  `enabled` BOOLEAN NOT NULL DEFAULT true,
  `updatedById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `email_templates_stageKey_key`(`stageKey`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
