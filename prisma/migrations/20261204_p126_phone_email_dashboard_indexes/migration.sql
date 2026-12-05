-- Additive performance indexes for Client File lookups, Dashboard counters, and Contact phone search
CREATE INDEX `leads_clientEmail_idx` ON `leads`(`clientEmail`);
CREATE INDEX `jobs_clientEmail_idx` ON `jobs`(`clientEmail`);
CREATE INDEX `jobs_isHistorical_cancelled_stage_idx` ON `jobs`(`isHistorical`, `cancelled`, `stage`);
CREATE INDEX `contacts_phone_idx` ON `contacts`(`phone`);
