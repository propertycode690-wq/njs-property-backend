import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockSendMail = vi.fn();
const mockLogActivity = vi.fn().mockResolvedValue({ id: 1 });
const mockEnsureCustomerUser = vi.fn();
const mockGenerateActivationToken = vi.fn();

let store;
const resetStore = () => {
  store = {
    nextEmailLogId: 100,
    emailLogs: [],
    leads: [],
    jobs: [],
    emailTemplates: [
      {
        stageKey: 'STAGE_1_WELCOME_LEVEL_2',
        name: 'Stage 1 Welcome — RICS Level 2 Home Survey',
        subject: 'Your RICS Level 2 Home Survey | {{propertyAddress}}',
        bodyHtml:
          '<p>Dear {{customerFirstName}}, {{propertyAddress}} {{activationBlock}} {{sampleReportSentence}} {{phoneMain}} {{loginToBookButton}}</p>',
        enabled: true,
      },
      {
        stageKey: 'STAGE_1_WELCOME_VALUATION',
        name: 'Stage 1 Welcome — RICS Red Book Valuation',
        subject: 'Your RICS Red Book Valuation | {{propertyAddress}}',
        bodyHtml:
          '<p>Dear {{customerFirstName}}, {{propertyAddress}} {{activationBlock}} {{sampleReportSentence}} {{phoneMain}} {{loginToBookButton}}</p>',
        enabled: true,
      },
    ],
    systemSettings: [],
    stageEmailAttachments: [],
  };
};

vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(() => ({
      sendMail: mockSendMail,
    })),
  },
}));

vi.mock('../src/config/db.js', () => ({
  prisma: {
    emailLog: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.id !== undefined) return store.emailLogs.find((r) => r.id === where.id) || null;
        if (where.dedupeKey !== undefined) return store.emailLogs.find((r) => r.dedupeKey === where.dedupeKey) || null;
        return null;
      }),
      create: vi.fn(async ({ data }) => {
        if (data.dedupeKey && store.emailLogs.some((r) => r.dedupeKey === data.dedupeKey)) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const row = {
          id: store.nextEmailLogId++,
          jobId: null,
          leadId: null,
          appointmentId: null,
          providerId: null,
          htmlBody: null,
          errorMessage: null,
          sentAt: new Date(),
          ...data,
        };
        store.emailLogs.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }) => {
        const idx = store.emailLogs.findIndex((r) => r.id === where.id);
        if (idx < 0) throw new Error('EmailLog not found');
        store.emailLogs[idx] = { ...store.emailLogs[idx], ...data };
        return store.emailLogs[idx];
      }),
    },
    lead: {
      findUnique: vi.fn(async ({ where }) => store.leads.find((l) => l.id === where.id) || null),
    },
    job: {
      findUnique: vi.fn(async ({ where }) => store.jobs.find((j) => j.id === where.id) || null),
    },
    emailTemplate: {
      findUnique: vi.fn(async ({ where }) => store.emailTemplates.find((t) => t.stageKey === where.stageKey) || null),
      create: vi.fn(async ({ data }) => {
        store.emailTemplates.push(data);
        return data;
      }),
    },
    systemSetting: {
      findUnique: vi.fn(async ({ where }) => store.systemSettings.find((s) => s.key === where.key) || null),
    },
    stageEmailAttachment: {
      findMany: vi.fn(async () => store.stageEmailAttachments),
    },
  },
}));

vi.mock('../src/services/activityService.js', () => ({
  logActivity: (...args) => mockLogActivity(...args),
}));

vi.mock('../src/config/companyConfig.js', () => ({
  DEFAULT_COMPANY_CONFIG: {
    companyName: 'NJS Property Group',
    legalName: 'NJS Property Group Ltd',
    displayAddress: 'The Belmont, Uxbridge',
    telephone: '03333052777',
    telephoneDisplay: '0333 305 2777',
    email: 'info@njspropertygroup.com',
    ricsFirmNumber: '123456',
  },
  getCompanyConfig: vi.fn().mockResolvedValue({
    companyName: 'NJS Property Group',
    companyLegalName: 'NJS Property Group Ltd',
    emailInfo: 'info@njspropertygroup.com',
    phoneMain: '0333 305 2777',
    registeredOfficeAddress: 'The Belmont, Uxbridge',
    tradingAddress: 'The Belmont, Uxbridge',
    displayAddress: 'The Belmont, Uxbridge',
    ricsFirmNumber: '123456',
  }),
}));

vi.mock('../src/services/customerUserService.js', () => ({
  ensureCustomerUser: (...args) => mockEnsureCustomerUser(...args),
  generateActivationToken: (...args) => mockGenerateActivationToken(...args),
}));

vi.mock('../src/utils/emailLogo.js', () => ({
  getLogoUrl: () => 'https://njspropertygroup.com/images/njs-official-logo.png',
  renderEmailLogoHtml: () => '<img src="https://njspropertygroup.com/images/njs-official-logo.png" alt="NJS" />',
}));

import { prisma } from '../src/config/db.js';
import { resendEmailLog } from '../src/controllers/emailLogController.js';
import { sendViaProvider, isStage1WelcomeTemplateKey } from '../src/services/emailProvider.js';
import { dispatchAutomatedEventEmail } from '../src/services/emailAutomationService.js';

function makeMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('Phase 2 — Resend & Email Provider Logging', () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    resetStore();
    vi.clearAllMocks();
    process.env.EMAIL_PROVIDER = 'smtp';
    process.env.SMTP_HOST = 'smtp.example.invalid';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_USER = 'mailer@example.invalid';
    process.env.SMTP_PASS = 'test-pass';
    process.env.EMAIL_FROM = 'NJS Property Group <info@example.invalid>';
    process.env.RESEND_API_KEY = '';
    process.env.FRONTEND_URL = 'http://localhost:5175';

    mockSendMail.mockResolvedValue({ messageId: 'smtp-msg-999' });
    mockEnsureCustomerUser.mockResolvedValue({
      id: 501,
      email: 'test@example.invalid',
      name: 'Test LSD Customer',
      status: 'PENDING',
      tokenVersion: 0,
    });
    mockGenerateActivationToken.mockReturnValue('fresh.jwt.activation.token.12345');
  });

  afterEach(() => {
    process.env = { ...prevEnv };
  });

  it('1. Stage 1 Welcome resend re-renders fresh activation link, preserves EmailLog context, creates NO orphan GENERAL row, and logs WELCOME_EMAIL_SENT', async () => {
    store.leads.push({
      id: 10,
      reference: 'LSD-2026-0110',
      clientName: 'Test LSD Customer',
      clientEmail: 'test@example.invalid',
      clientPhone: '07700900111',
      propertyAddress: '',
      postcode: 'UB8 1HE',
      serviceType: 'Level 2 Home Survey',
      source: 'Local Surveyors Direct',
    });
    store.emailLogs.push({
      id: 10,
      jobId: null,
      leadId: 10,
      recipientEmail: 'test@example.invalid',
      recipientRole: 'CUSTOMER',
      templateKey: 'STAGE_1_WELCOME_LEVEL_2',
      dedupeKey: 'STAGE_1_WELCOME:lead:10',
      status: 'FAILED',
      provider: 'smtp',
      providerId: null,
      subject: 'Your RICS Level 2 Home Survey | UB8 1HE',
      htmlBody: '<a href="http://localhost:5175/activate?token=***MASKED***">Activate</a>',
      errorMessage: 'Previous SMTP error',
      sentAt: new Date('2026-12-01T10:00:00Z'),
    });

    const req = { params: { id: '10' }, user: { id: 1 } };
    const res = makeMockRes();
    const next = vi.fn();

    await resendEmailLog(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body.data.sent).toBe(true);

    // Outbound HTML sent to SMTP must contain the fresh real token, NEVER ***MASKED***
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    const sentMailArgs = mockSendMail.mock.calls[0][0];
    expect(sentMailArgs.html).toContain('fresh.jwt.activation.token.12345');
    expect(sentMailArgs.html).not.toContain('***MASKED***');
    expect(sentMailArgs.replyTo).toBe('info@njspropertygroup.com');

    // No orphan GENERAL record created; original record updated in place
    expect(prisma.emailLog.create).not.toHaveBeenCalled();
    expect(store.emailLogs).toHaveLength(1);
    expect(store.emailLogs[0]).toMatchObject({
      id: 10,
      leadId: 10,
      jobId: null,
      templateKey: 'STAGE_1_WELCOME_LEVEL_2',
      recipientRole: 'CUSTOMER',
      recipientEmail: 'test@example.invalid',
      dedupeKey: 'STAGE_1_WELCOME:lead:10',
      status: 'SENT',
      providerId: 'smtp-msg-999',
      errorMessage: null,
    });
    // Stored htmlBody in EmailLog must remain masked
    expect(store.emailLogs[0].htmlBody).toContain('?token=***MASKED***');
    expect(store.emailLogs[0].htmlBody).not.toContain('fresh.jwt.activation.token.12345');

    // ActivityEvent logged as WELCOME_EMAIL_SENT
    expect(mockLogActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        leadId: 10,
        type: 'WELCOME_EMAIL_SENT',
      })
    );
  });

  it('2. Stage 1 Welcome resend failure updates original EmailLog to FAILED without creating orphan GENERAL rows', async () => {
    store.leads.push({
      id: 11,
      reference: 'LSD-2026-0111',
      clientName: 'Fail Retry',
      clientEmail: 'test@example.invalid',
      clientPhone: '07700900112',
      propertyAddress: '10 High St',
      postcode: 'W5 2AA',
      serviceType: 'Level 2 Home Survey',
      source: 'Local Surveyors Direct',
    });
    store.emailLogs.push({
      id: 11,
      jobId: null,
      leadId: 11,
      recipientEmail: 'test@example.invalid',
      recipientRole: 'CUSTOMER',
      templateKey: 'STAGE_1_WELCOME_LEVEL_2',
      dedupeKey: 'STAGE_1_WELCOME:lead:11',
      status: 'FAILED',
      provider: 'smtp',
      providerId: null,
      subject: 'Your RICS Level 2 Home Survey | 10 High St, W5 2AA',
      htmlBody: '<a href="http://localhost:5175/activate?token=***MASKED***">Activate</a>',
      errorMessage: 'Old error',
      sentAt: new Date(),
    });

    mockSendMail.mockRejectedValueOnce(new Error('SMTP 550 mailbox unavailable'));

    const req = { params: { id: '11' }, user: { id: 1 } };
    const res = makeMockRes();
    const next = vi.fn();

    await resendEmailLog(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.body.data.sent).toBe(false);
    expect(prisma.emailLog.create).not.toHaveBeenCalled();
    expect(store.emailLogs).toHaveLength(1);
    expect(store.emailLogs[0]).toMatchObject({
      id: 11,
      leadId: 11,
      templateKey: 'STAGE_1_WELCOME_LEVEL_2',
      dedupeKey: 'STAGE_1_WELCOME:lead:11',
      status: 'FAILED',
      errorMessage: 'SMTP 550 mailbox unavailable',
    });
  });

  it('3. Stage 1 resend refuses masked-token fallback when leadId is missing or service is unmapped, and succeeds once service is mapped', async () => {
    store.emailLogs.push({
      id: 12,
      jobId: null,
      leadId: null,
      recipientEmail: 'test@example.invalid',
      recipientRole: 'CUSTOMER',
      templateKey: 'STAGE_1_WELCOME_LEVEL_2',
      dedupeKey: 'STAGE_1_WELCOME:orphan',
      status: 'FAILED',
      subject: 'Welcome',
      htmlBody: '<a href="http://localhost:5175/activate?token=***MASKED***">Activate</a>',
      sentAt: new Date(),
    });

    const nextMissingLead = vi.fn();
    await resendEmailLog({ params: { id: '12' }, user: { id: 1 } }, makeMockRes(), nextMissingLead);
    expect(nextMissingLead).toHaveBeenCalledTimes(1);
    expect(nextMissingLead.mock.calls[0][0].statusCode).toBe(400);
    expect(mockSendMail).not.toHaveBeenCalled();

    // Unmapped lead cannot be resent until service is updated
    store.leads.push({
      id: 13,
      reference: 'LSD-2026-0113',
      clientName: 'Unmapped Lead',
      clientEmail: 'test@example.invalid',
      propertyAddress: '',
      postcode: 'UB8 1HE',
      serviceType: 'General / needs review',
      source: 'Local Surveyors Direct',
    });
    store.emailLogs.push({
      id: 13,
      jobId: null,
      leadId: 13,
      recipientEmail: 'test@example.invalid',
      recipientRole: 'CUSTOMER',
      templateKey: 'STAGE_1_WELCOME_UNMAPPED',
      dedupeKey: 'STAGE_1_WELCOME:lead:13',
      status: 'FAILED',
      provider: 'dispatch_blocked',
      subject: 'Welcome Email Blocked',
      htmlBody: null,
      errorMessage: 'NO_APPROVED_TEMPLATE_FOR_SERVICE',
      sentAt: new Date(),
    });

    const nextUnmapped = vi.fn();
    await resendEmailLog({ params: { id: '13' }, user: { id: 1 } }, makeMockRes(), nextUnmapped);
    expect(nextUnmapped).toHaveBeenCalledTimes(1);
    expect(nextUnmapped.mock.calls[0][0].statusCode).toBe(400);
    expect(mockSendMail).not.toHaveBeenCalled();

    // Admin updates lead serviceType -> resend now succeeds and updates templateKey on original row
    store.leads[0].serviceType = 'Level 2 Home Survey';
    const resMapped = makeMockRes();
    const nextMapped = vi.fn();
    await resendEmailLog({ params: { id: '13' }, user: { id: 1 } }, resMapped, nextMapped);

    expect(nextMapped).not.toHaveBeenCalled();
    expect(resMapped.body.data.sent).toBe(true);
    expect(store.emailLogs).toHaveLength(2); // ids 12 and 13 only, no orphan
    expect(store.emailLogs[1]).toMatchObject({
      id: 13,
      leadId: 13,
      templateKey: 'STAGE_1_WELCOME_LEVEL_2',
      status: 'SENT',
      errorMessage: null,
    });
  });

  it('4. Non-Stage-1 email resend preserves existing behaviour, blocks masked tokens, and creates NO orphan GENERAL row', async () => {
    store.emailLogs.push({
      id: 20,
      jobId: 77,
      leadId: 55,
      recipientEmail: 'test@example.invalid',
      recipientRole: 'CUSTOMER',
      templateKey: 'STAGE_2_QUOTE_ISSUED',
      dedupeKey: 'STAGE_2_QUOTE_ISSUED:quote:77',
      status: 'FAILED',
      provider: 'smtp',
      subject: 'Official RICS Home Survey Quotation',
      htmlBody: '<p>Your fee is £500.00</p>',
      errorMessage: 'Temporary error',
      sentAt: new Date(),
    });

    const res = makeMockRes();
    const next = vi.fn();
    await resendEmailLog({ params: { id: '20' }, user: { id: 1 } }, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.body.data.sent).toBe(true);
    expect(prisma.emailLog.create).not.toHaveBeenCalled();
    expect(store.emailLogs).toHaveLength(1);
    expect(store.emailLogs[0]).toMatchObject({
      id: 20,
      jobId: 77,
      leadId: 55,
      templateKey: 'STAGE_2_QUOTE_ISSUED',
      status: 'SENT',
    });
    expect(mockLogActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 77,
        leadId: 55,
        type: 'EMAIL_SENT',
      })
    );

    // Non-Stage-1 log containing masked token must be rejected
    store.emailLogs.push({
      id: 21,
      jobId: null,
      leadId: null,
      recipientEmail: 'test@example.invalid',
      recipientRole: 'CUSTOMER',
      templateKey: 'PASSWORD_RESET',
      dedupeKey: 'pw-reset-21',
      status: 'FAILED',
      subject: 'Reset password',
      htmlBody: '<a href="http://localhost:5175/reset-password?token=***MASKED***">Reset</a>',
      sentAt: new Date(),
    });
    const nextMasked = vi.fn();
    await resendEmailLog({ params: { id: '21' }, user: { id: 1 } }, makeMockRes(), nextMasked);
    expect(nextMasked).toHaveBeenCalledTimes(1);
    expect(nextMasked.mock.calls[0][0].statusCode).toBe(400);
  });

  it('5. emailProvider classifies all STAGE_1_WELCOME_* keys as WELCOME_EMAIL_SENT, unrelated/unmapped as EMAIL_SENT, and honors skipLog', async () => {
    expect(isStage1WelcomeTemplateKey('STAGE_1_WELCOME_LEVEL_2')).toBe(true);
    expect(isStage1WelcomeTemplateKey('STAGE_1_WELCOME_VALUATION')).toBe(true);
    expect(isStage1WelcomeTemplateKey('STAGE_1_WELCOME')).toBe(true);
    expect(isStage1WelcomeTemplateKey('STAGE_1_WELCOME_UNMAPPED')).toBe(false);
    expect(isStage1WelcomeTemplateKey('STAGE_2_QUOTE_ISSUED')).toBe(false);

    await sendViaProvider({
      from: 'NJS <info@example.invalid>',
      to: 'test@example.invalid',
      subject: 'Welcome L2',
      html: '<p>Hi</p>',
      leadId: 30,
      templateKey: 'STAGE_1_WELCOME_LEVEL_2',
    });
    await sendViaProvider({
      from: 'NJS <info@example.invalid>',
      to: 'test@example.invalid',
      subject: 'Welcome Val',
      html: '<p>Hi</p>',
      leadId: 31,
      templateKey: 'STAGE_1_WELCOME_VALUATION',
    });
    await sendViaProvider({
      from: 'NJS <info@example.invalid>',
      to: 'test@example.invalid',
      subject: 'Quote',
      html: '<p>Quote</p>',
      jobId: 40,
      templateKey: 'STAGE_2_QUOTE_ISSUED',
    });

    expect(mockLogActivity).toHaveBeenNthCalledWith(1, expect.objectContaining({ leadId: 30, type: 'WELCOME_EMAIL_SENT' }));
    expect(mockLogActivity).toHaveBeenNthCalledWith(2, expect.objectContaining({ leadId: 31, type: 'WELCOME_EMAIL_SENT' }));
    expect(mockLogActivity).toHaveBeenNthCalledWith(3, expect.objectContaining({ jobId: 40, type: 'EMAIL_SENT' }));
    expect(store.emailLogs).toHaveLength(3);

    // skipLog: true must send without creating EmailLog or calling logActivity from writeLog
    await sendViaProvider({
      from: 'NJS <info@example.invalid>',
      to: 'test@example.invalid',
      subject: 'SkipLog Test',
      html: '<p>No new log</p>',
      leadId: 99,
      templateKey: 'STAGE_1_WELCOME_LEVEL_2',
      skipLog: true,
    });
    expect(store.emailLogs).toHaveLength(3);
  });

  it('6. emailAutomationService.dispatchAutomatedEventEmail retains existing EmailLog & deduplication behaviour', async () => {
    const first = await dispatchAutomatedEventEmail({
      eventKey: 'QUOTE_ISSUED',
      to: 'test@example.invalid',
      jobId: 88,
      context: {
        reference: 'QUO-2026-0088',
        clientName: 'Automation Client',
        propertyAddress: '10 High St',
        serviceType: 'Level 2 Home Survey',
        totalAmount: '600.00',
      },
    });

    expect(first.sent).toBe(true);
    expect(first.deduplicated).toBe(false);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    expect(store.emailLogs.length).toBeGreaterThanOrEqual(1);

    const second = await dispatchAutomatedEventEmail({
      eventKey: 'QUOTE_ISSUED',
      to: 'test@example.invalid',
      jobId: 88,
      context: { reference: 'QUO-2026-0088' },
    });
    expect(second.deduplicated).toBe(true);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });
});
