import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockLogActivity = vi.fn(async () => ({ id: 1 }));
const mockSendInspectionBookedEmail = vi.fn(async () => ({ success: true }));
const mockSendInspectionWentAheadEmail = vi.fn(async () => ({ success: true }));

const prismaMock = {
  job: {
    findUnique: vi.fn(async () => null),
    findFirst: vi.fn(async () => null),
    update: vi.fn(async ({ where, data }) => ({
      id: where.id,
      reference: 'JOB-2026-100',
      clientName: 'Test Client',
      clientEmail: 'client@example.invalid',
      propertyAddress: '10 Test St',
      serviceType: 'RICS Level 2 Home Survey',
      stage: data.stage || 'BOOKED',
      inspectionDate: data.inspectionDate || new Date('2026-12-15T09:00:00Z'),
      inspectionTime: data.inspectionTime || '09:00',
      surveyorId: data.surveyorId || 55,
      surveyor: { id: 55, name: 'Test Surveyor', phone: '07700 900000' },
    })),
  },
  user: {
    findUnique: vi.fn(async () => ({ id: 55, name: 'Test Surveyor' })),
    findFirst: vi.fn(async () => ({ id: 200 })),
  },
  appointment: {
    updateMany: vi.fn(async () => ({ count: 1 })),
    create: vi.fn(async ({ data }) => ({ id: 700, ...data })),
  },
  notification: { create: vi.fn(async () => ({ id: 1 })) },
  auditLog: { create: vi.fn(async () => ({ id: 1 })) },
  callLog: { create: vi.fn(async () => ({ id: 1 })) },
};

vi.mock('../src/config/db.js', () => ({ prisma: prismaMock }));
vi.mock('../src/services/activityService.js', () => ({
  logActivity: (...args) => mockLogActivity(...args),
}));
vi.mock('../src/services/emailService.js', () => ({
  sendInspectionBookedEmail: (...args) => mockSendInspectionBookedEmail(...args),
  sendInspectionWentAheadEmail: (...args) => mockSendInspectionWentAheadEmail(...args),
  sendPostInspectionUpdateEmail: vi.fn(async () => ({ success: true })),
  sendReportReadyEmail: vi.fn(async () => ({ success: true })),
}));
vi.mock('../src/services/dashboardHistoryService.js', () => ({
  clearHistoryCache: vi.fn(),
}));

const { confirmInspectionWentAhead, rescheduleSurveyJob } = await import(
  '../src/controllers/surveyJobsController.js'
);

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

describe('Inspection & Calendar Workflow fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('confirmInspectionWentAhead logs ActivityEvent with type (not eventType) and completes Appointment', async () => {
    prismaMock.job.findFirst.mockResolvedValueOnce({
      id: 1538,
      reference: 'SB-1871716',
      stage: 'BOOKED',
      clientId: 200,
      clientName: 'Test Client',
      clientEmail: 'client@example.invalid',
      propertyAddress: '82 Branksome Hill Road',
      serviceType: 'Level 3 Survey',
      surveyor: { id: 55, name: 'Test Surveyor' },
    });

    const req = { params: { id: '1538' }, user: { id: 1, role: 'ADMIN', name: 'Admin' } };
    const res = createRes();
    const next = vi.fn();

    await confirmInspectionWentAhead(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(mockLogActivity).toHaveBeenCalledTimes(1);
    expect(mockLogActivity.mock.calls[0][0].type).toBe('INSPECTION_WENT_AHEAD_CONFIRMED');
    expect(mockLogActivity.mock.calls[0][0].eventType).toBeUndefined();
    expect(prismaMock.appointment.updateMany).toHaveBeenCalledWith({
      where: { jobId: 1538, status: 'SCHEDULED' },
      data: { status: 'COMPLETED' },
    });
    expect(mockSendInspectionWentAheadEmail).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: 1538 })
    );
  });

  it('rescheduleSurveyJob logs type INSPECTION_REARRANGED, passes jobId to email, and syncs Appointment', async () => {
    prismaMock.job.findUnique.mockResolvedValueOnce({
      id: 1538,
      reference: 'SB-1871716',
      stage: 'BOOKED',
      clientId: 200,
      clientName: 'Test Client',
      clientEmail: 'client@example.invalid',
      propertyAddress: '82 Branksome Hill Road',
      serviceType: 'Level 3 Survey',
      surveyorId: 55,
    });

    const req = {
      params: { id: '1538' },
      user: { id: 1, role: 'ADMIN', name: 'Admin' },
      body: {
        inspectionDate: '2026-12-20T10:00:00.000Z',
        inspectionTime: '10:00',
        surveyorId: 55,
        reason: 'Client requested',
      },
    };
    const res = createRes();
    const next = vi.fn();

    await rescheduleSurveyJob(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(mockLogActivity).toHaveBeenCalledTimes(1);
    expect(mockLogActivity.mock.calls[0][0].type).toBe('INSPECTION_REARRANGED');
    expect(mockSendInspectionBookedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: 1538 })
    );
    expect(prismaMock.appointment.updateMany).toHaveBeenCalled();
    expect(prismaMock.appointment.create).toHaveBeenCalled();
  });

  it('rescheduleSurveyJob blocks CUSTOMER from rescheduling another client job', async () => {
    prismaMock.job.findUnique.mockResolvedValueOnce({
      id: 1538,
      clientId: 999,
      clientEmail: 'other@example.invalid',
    });

    const req = {
      params: { id: '1538' },
      user: { id: 200, role: 'CUSTOMER', email: 'me@example.invalid' },
      body: { inspectionDate: '2026-12-20' },
    };
    const res = createRes();
    const next = vi.fn();

    await rescheduleSurveyJob(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0].statusCode).toBe(403);
  });
});
