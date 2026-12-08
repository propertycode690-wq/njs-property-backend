import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSendReportReadyEmail = vi.fn(async () => ({ success: true }));

const prismaMock = {
  job: {
    findFirst: vi.fn(async () => null),
    findUnique: vi.fn(async () => null),
    update: vi.fn(async ({ where, data }) => ({
      id: where.id,
      reference: 'JOB-2026-500',
      clientName: 'Test Client',
      clientEmail: 'client@example.invalid',
      propertyAddress: '10 Test St',
      serviceType: 'Level 3 Survey',
      leadId: 100,
      ...data,
    })),
  },
  document: {
    findFirst: vi.fn(async () => null),
    findUnique: vi.fn(async () => null),
    updateMany: vi.fn(async () => ({ count: 0 })),
  },
  reportVersion: {
    findFirst: vi.fn(async () => null),
    updateMany: vi.fn(async () => ({ count: 0 })),
  },
  user: {
    findFirst: vi.fn(async () => null),
  },
  auditLog: {
    create: vi.fn(async () => ({ id: 1 })),
  },
  notification: {
    create: vi.fn(async () => ({ id: 1 })),
  },
};

vi.mock('../src/config/db.js', () => ({ prisma: prismaMock }));
vi.mock('../src/services/emailService.js', () => ({
  sendReportReadyEmail: (...args) => mockSendReportReadyEmail(...args),
  sendPostInspectionUpdateEmail: vi.fn(async () => ({ success: true })),
  sendInspectionBookedEmail: vi.fn(async () => ({ success: true })),
  sendInspectionWentAheadEmail: vi.fn(async () => ({ success: true })),
}));
vi.mock('../src/services/activityService.js', () => ({
  logActivity: vi.fn(async () => ({ id: 1 })),
}));
vi.mock('../src/services/trustpilotService.js', () => ({
  scheduleReviewInvitation: vi.fn(async () => null),
}));
vi.mock('../src/services/dashboardHistoryService.js', () => ({
  clearHistoryCache: vi.fn(),
}));

const { updateJobStage } = await import('../src/controllers/surveyJobsController.js');
const { approveQaReport } = await import('../src/controllers/reportsAndAnalyticsController.js');

const createRes = () => ({
  statusCode: 200,
  body: null,
  status(c) {
    this.statusCode = c;
    return this;
  },
  json(p) {
    this.body = p;
    return this;
  },
});

describe('Stage 6 (COMPLETE) report guardrails', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('updateJobStage rejects QA_REVIEW -> COMPLETE when no report PDF exists', async () => {
    prismaMock.job.findFirst.mockResolvedValueOnce({
      id: 15180,
      reference: 'JOB-2026-15334',
      stage: 'QA_REVIEW',
      reportPdfUrl: null,
    });

    const req = {
      params: { id: '15180' },
      user: { id: 1, role: 'ADMIN' },
      body: { newStage: 'COMPLETE' },
    };
    const res = createRes();
    const next = vi.fn();

    await updateJobStage(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0].statusCode).toBe(400);
    expect(prismaMock.job.update).not.toHaveBeenCalled();
  });

  it('approveQaReport does NOT move job to Stage 6 COMPLETE when email fails', async () => {
    prismaMock.job.findFirst.mockResolvedValueOnce({
      id: 15180,
      reference: 'JOB-2026-15334',
      stage: 'QA_REVIEW',
      clientName: 'rd23565',
      clientEmail: 'client@example.invalid',
      propertyAddress: '5 Priory Lodge',
      serviceType: 'Level 2 Survey',
      reportPdfUrl: '/api/v1/documents/10/download',
    });
    mockSendReportReadyEmail.mockResolvedValueOnce({ success: false, error: 'SMTP unavailable' });

    const req = {
      params: { id: '15180' },
      user: { id: 1, role: 'ADMIN', name: 'Admin' },
      body: { releaseNow: true },
    };
    const res = createRes();
    const next = vi.fn();

    await approveQaReport(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(prismaMock.job.update.mock.calls[0][0].data.stage).toBe('QA_REVIEW');
  });

  it('approveQaReport moves job to Stage 6 COMPLETE only after email succeeds', async () => {
    prismaMock.job.findFirst.mockResolvedValueOnce({
      id: 15180,
      reference: 'JOB-2026-15334',
      stage: 'QA_REVIEW',
      clientName: 'rd23565',
      clientEmail: 'client@example.invalid',
      propertyAddress: '5 Priory Lodge',
      serviceType: 'Level 2 Survey',
      reportPdfUrl: '/api/v1/documents/10/download',
    });
    mockSendReportReadyEmail.mockResolvedValueOnce({ success: true });

    const req = {
      params: { id: '15180' },
      user: { id: 1, role: 'ADMIN', name: 'Admin' },
      body: { releaseNow: true },
    };
    const res = createRes();
    const next = vi.fn();

    await approveQaReport(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(prismaMock.job.update.mock.calls[0][0].data.stage).toBe('COMPLETE');
  });
});
