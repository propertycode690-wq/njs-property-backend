import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { verifySurveyBookerImport } from '../services/importVerificationService.js';

const signoffKey = (batchId) => `import_signoff_batch_${batchId}`;

async function getSignOffRecord(batchId) {
  const row = await prisma.systemSetting.findUnique({ where: { key: signoffKey(batchId) } });
  if (!row?.value) return { verifiedSamples: {}, accepted: false, acceptedBy: null, acceptedAt: null, notes: '' };
  try {
    return JSON.parse(row.value);
  } catch {
    return { verifiedSamples: {}, accepted: false, acceptedBy: null, acceptedAt: null, notes: '' };
  }
}

async function saveSignOffRecord(batchId, data) {
  await prisma.systemSetting.upsert({
    where: { key: signoffKey(batchId) },
    update: { value: JSON.stringify(data), category: 'IMPORT' },
    create: { key: signoffKey(batchId), value: JSON.stringify(data), category: 'IMPORT' },
  });
}

export const listImportBatches = async (req, res, next) => {
  try {
    const batches = await prisma.importBatch.findMany({
      orderBy: { startedAt: 'desc' },
      take: 50,
    });
    const signOffs = await prisma.systemSetting.findMany({
      where: { key: { in: batches.map((b) => signoffKey(b.id)) } },
    });
    const signMap = Object.fromEntries(
      signOffs.map((s) => {
        try {
          return [s.key, JSON.parse(s.value)];
        } catch {
          return [s.key, null];
        }
      })
    );
    const enriched = batches.map((b) => ({
      ...b,
      signOff: signMap[signoffKey(b.id)] || { verifiedSamples: {}, accepted: false },
    }));
    return ApiResponse.success(res, { batches: enriched });
  } catch (err) {
    return next(err);
  }
};

export const getImportBatchReport = async (req, res, next) => {
  try {
    const batchId = parseInt(req.params.id, 10);
    if (Number.isNaN(batchId)) throw ApiError.badRequest('Invalid batch ID.');

    const batch = await prisma.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw ApiError.notFound('Import batch not found.');

    const [report, signOff] = await Promise.all([
      verifySurveyBookerImport({ batchId, sampleSize: 25 }),
      getSignOffRecord(batchId),
    ]);

    return ApiResponse.success(res, { batch, report, signOff });
  } catch (err) {
    return next(err);
  }
};

export const toggleSampleVerified = async (req, res, next) => {
  try {
    const batchId = parseInt(req.params.id, 10);
    if (Number.isNaN(batchId)) throw ApiError.badRequest('Invalid batch ID.');
    const { externalRef, verified } = req.body || {};
    if (!externalRef) throw ApiError.badRequest('externalRef is required.');

    const batch = await prisma.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw ApiError.notFound('Import batch not found.');

    const current = await getSignOffRecord(batchId);
    const nextSignOff = {
      ...current,
      verifiedSamples: {
        ...(current.verifiedSamples || {}),
        [String(externalRef)]: Boolean(verified),
      },
    };
    await saveSignOffRecord(batchId, nextSignOff);
    return ApiResponse.success(res, { signOff: nextSignOff }, 'Sample verification updated');
  } catch (err) {
    return next(err);
  }
};

export const acceptImportBatch = async (req, res, next) => {
  try {
    const batchId = parseInt(req.params.id, 10);
    if (Number.isNaN(batchId)) throw ApiError.badRequest('Invalid batch ID.');
    const { notes = '' } = req.body || {};

    const batch = await prisma.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw ApiError.notFound('Import batch not found.');

    const current = await getSignOffRecord(batchId);
    const nextSignOff = {
      ...current,
      accepted: true,
      acceptedBy: req.user?.email || req.user?.name || 'Admin',
      acceptedAt: new Date().toISOString(),
      notes: String(notes || '').trim(),
    };
    await saveSignOffRecord(batchId, nextSignOff);

    await prisma.auditLog
      .create({
        data: {
          userId: req.user?.id || null,
          action: 'IMPORT_BATCH_ACCEPTED',
          details: `Import batch #${batchId} (${batch.fileName}) accepted and signed off by ${nextSignOff.acceptedBy}.`,
        },
      })
      .catch(() => {});

    return ApiResponse.success(res, { signOff: nextSignOff }, 'Import batch signed off');
  } catch (err) {
    return next(err);
  }
};
