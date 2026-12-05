-- P30: Property Intelligence Cache & Anonymised Usage Log
CREATE TABLE IF NOT EXISTS `property_intelligence_cache` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `postcode` VARCHAR(16) NOT NULL,
  `providerKey` VARCHAR(64) NOT NULL,
  `payloadJson` JSON NOT NULL,
  `dataAsOf` VARCHAR(64) NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `property_intelligence_cache_postcode_providerKey_key`(`postcode`, `providerKey`),
  INDEX `property_intelligence_cache_expiresAt_idx`(`expiresAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `property_intelligence_logs` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `postcodePrefix` VARCHAR(8) NOT NULL,
  `providersLoaded` INT NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `property_intelligence_logs_createdAt_idx`(`createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
