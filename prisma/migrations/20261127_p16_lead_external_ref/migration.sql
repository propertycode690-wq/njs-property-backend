-- Additive migration for P16: Lead.externalRef unique per source

ALTER TABLE `leads`
    ADD COLUMN `externalRef` VARCHAR(191) NULL;

CREATE UNIQUE INDEX `leads_source_externalRef_key` ON `leads`(`source`, `externalRef`);
