import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockSendMail = vi.fn();
const mockResendSend = vi.fn();
const mockEmailLogCreate = vi.fn();
const mockNotificationCreate = vi.fn();

vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(() => ({
      sendMail: mockSendMail,
    })),
  },
}));

vi.mock('resend', () => ({
  Resend: class {
    constructor() {
      this.emails = { send: mockResendSend };
    }
  },
}));

vi.mock('../src/config/db.js', () => ({
  prisma: {
    emailLog: {
      create: (...args) => mockEmailLogCreate(...args),
      findFirst: vi.fn(async () => ({ sentAt: new Date('2026-12-08T05:10:00Z'), provider: 'gmail_api' })),
      count: vi.fn(async () => 42),
    },
    notification: {
      create: (...args) => mockNotificationCreate(...args),
    },
    systemSetting: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
    },
  },
}));

vi.mock('../src/services/activityService.js', () => ({
  logActivity: vi.fn().mockResolvedValue(null),
}));

vi.mock('../src/utils/emailLogo.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getLogoReachabilityStatus: vi.fn(async () => {
      throw new Error('Network slow');
    }),
  };
});

const { sendViaProvider } = await import('../src/services/emailProvider.js');
const { getEmailStatus } = await import('../src/controllers/settingsController.js');
const { notifyAdmins } = await import('../src/services/adminNotificationService.js');

describe('Gmail fallback hardening, getEmailStatus metadata & admin email templates', () => {
  const prevEnv = { ...process.env };
  const origFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.EMAIL_PROVIDER = 'gmail_api';
    process.env.GMAIL_USER = 'info@njspropertygroup.com';
    process.env.GMAIL_CLIENT_ID = 'client-id';
    process.env.GMAIL_CLIENT_SECRET = 'client-secret';
    process.env.GMAIL_REFRESH_TOKEN = 'refresh-token';
    process.env.RESEND_API_KEY = 're_test_valid_123456';
    delete process.env.ALLOW_RESEND_FALLBACK;
    delete process.env.SMTP_HOST;
    mockEmailLogCreate.mockResolvedValue({ id: 501 });
    mockNotificationCreate.mockResolvedValue({ id: 901 });
  });

  afterEach(() => {
    process.env = { ...prevEnv };
    global.fetch = origFetch;
  });

  it('does NOT silently fall back to Resend when Gmail API fails and ALLOW_RESEND_FALLBACK is unset', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ error_description: 'Token has been expired or revoked' }),
    });

    const res = await sendViaProvider({
      from: 'NJS Property Group <info@njspropertygroup.com>',
      to: 'client@example.invalid',
      subject: 'Test',
      html: '<p>Hi</p>',
    });

    expect(res.success).toBe(false);
    expect(res.provider).toBe('gmail_api');
    expect(res.error).toContain('Token has been expired or revoked');
    expect(mockResendSend).not.toHaveBeenCalled();
  });

  it('falls back to Resend ONLY when ALLOW_RESEND_FALLBACK is true', async () => {
    process.env.ALLOW_RESEND_FALLBACK = 'true';
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ error_description: 'Temporary Gmail outage' }),
    });
    mockResendSend.mockResolvedValueOnce({ data: { id: 'resend-id-77' } });

    const res = await sendViaProvider({
      from: 'NJS Property Group <info@njspropertygroup.com>',
      to: 'client@example.invalid',
      subject: 'Fallback Test',
      html: '<p>Hi</p>',
    });

    expect(res.success).toBe(true);
    expect(res.provider).toBe('resend');
    expect(res.messageId).toBe('resend-id-77');
    expect(mockResendSend).toHaveBeenCalledTimes(1);
  });

  it('getEmailStatus returns Gmail OAuth/Sent metadata even if logo check throws', async () => {
    const req = {};
    const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(p) { this.body = p; return this; } };
    const next = vi.fn();

    await getEmailStatus(req, res, next);

    expect(next).not.toHaveBeenCalled();
    const d = res.body.data;
    expect(d.isConfigured).toBe(true);
    expect(d.provider).toBe('gmail_api');
    expect(d.sentFolderRecorded).toBe(true);
    expect(d.gmailOauthConfigured).toBe(true);
    expect(d.gmailRefreshTokenSet).toBe(true);
    expect(d.gmailUser).toBe('info@njspropertygroup.com');
    expect(d.logoReachable).toBe(false);
  });

  it('notifyAdmins(TERMS_SIGNED) logs ADMIN role and ADMIN_TERMS_SIGNED templateKey via Gmail API', async () => {
    mockSendMail.mockResolvedValueOnce({ message: Buffer.from('Subject: Signed\r\n\r\nOK') });
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ access_token: 'tok', expires_in: 3600 }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'gmail-admin-1' }) });

    const res = await notifyAdmins('TERMS_SIGNED', {
      customerName: 'Anna Denton',
      jobId: 15179,
      jobReference: 'JOB-2026-15216',
      summary: 'Signed terms',
    });

    expect(res.emailSent).toBe(true);
    expect(mockEmailLogCreate).toHaveBeenCalledTimes(1);
    const logData = mockEmailLogCreate.mock.calls[0][0].data;
    expect(logData.recipientRole).toBe('ADMIN');
    expect(logData.templateKey).toBe('ADMIN_TERMS_SIGNED');
    expect(logData.jobId).toBe(15179);
  });
});
