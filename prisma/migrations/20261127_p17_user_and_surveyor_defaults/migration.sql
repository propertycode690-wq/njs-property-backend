-- Additive migration for P17: User.mustChangePassword & non-prefilled SurveyorProfile defaults

ALTER TABLE `users`
    ADD COLUMN `mustChangePassword` BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE `surveyor_profiles`
    MODIFY COLUMN `accreditation` VARCHAR(191) NULL DEFAULT NULL,
    MODIFY COLUMN `piiValidated` BOOLEAN NOT NULL DEFAULT false,
    MODIFY COLUMN `rating` DOUBLE NULL DEFAULT NULL;
