-- Additive fields for Additional Clients (husband/wife/partner) and Individual -> Company conversion
ALTER TABLE `leads`
  ADD COLUMN `clientType` VARCHAR(32) NOT NULL DEFAULT 'INDIVIDUAL',
  ADD COLUMN `clientCompanyName` VARCHAR(191) NULL,
  ADD COLUMN `clientCompanyNumber` VARCHAR(64) NULL,
  ADD COLUMN `clientCompanyAddress` VARCHAR(255) NULL,
  ADD COLUMN `additionalClients` JSON NULL;

ALTER TABLE `jobs`
  ADD COLUMN `clientType` VARCHAR(32) NOT NULL DEFAULT 'INDIVIDUAL',
  ADD COLUMN `clientCompanyName` VARCHAR(191) NULL,
  ADD COLUMN `clientCompanyNumber` VARCHAR(64) NULL,
  ADD COLUMN `clientCompanyAddress` VARCHAR(255) NULL,
  ADD COLUMN `additionalClients` JSON NULL;
