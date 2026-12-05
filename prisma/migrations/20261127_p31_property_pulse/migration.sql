-- P31: Property Pulse News Items & NJS Commentary
CREATE TABLE IF NOT EXISTS `news_items` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `slug` VARCHAR(191) NULL,
  `kind` VARCHAR(32) NOT NULL DEFAULT 'FEED',
  `category` VARCHAR(32) NOT NULL DEFAULT 'MARKET',
  `title` VARCHAR(255) NOT NULL,
  `excerpt` VARCHAR(300) NOT NULL,
  `body` TEXT NULL,
  `author` VARCHAR(120) NULL,
  `sourceName` VARCHAR(120) NULL,
  `sourceUrl` VARCHAR(500) NULL,
  `dedupeKey` VARCHAR(191) NOT NULL,
  `status` VARCHAR(24) NOT NULL DEFAULT 'APPROVED',
  `publishedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `news_items_slug_key`(`slug`),
  UNIQUE INDEX `news_items_dedupeKey_key`(`dedupeKey`),
  INDEX `news_items_status_category_publishedAt_idx`(`status`, `category`, `publishedAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
