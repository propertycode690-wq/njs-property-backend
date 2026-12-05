-- P65: Combined Valuation Contract Packs, Approval Checklist, Valuation Schedule & Early-Start Consent
ALTER TABLE `surveyor_profiles`
  ADD COLUMN `isVerifiedValuer` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `valuerRegistrationNumber` VARCHAR(64) NULL;

ALTER TABLE `terms`
  ADD COLUMN `confirmationsJson` JSON NULL,
  ADD COLUMN `earlyStartRequested` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `earlyStartRequestedAt` DATETIME(3) NULL,
  ADD COLUMN `earlyStartIp` VARCHAR(64) NULL,
  ADD COLUMN `customerOrderFieldsJson` JSON NULL,
  ADD COLUMN `valuationScheduleSnapshotJson` JSON NULL;

ALTER TABLE `terms_template_versions`
  ADD COLUMN `sectionsJson` JSON NULL,
  ADD COLUMN `approvalChecklistJson` JSON NULL,
  ADD COLUMN `archived` BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE `jobs`
  ADD COLUMN `valuationScheduleJson` JSON NULL,
  ADD COLUMN `valuerId` INTEGER NULL;
