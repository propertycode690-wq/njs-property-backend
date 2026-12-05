import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockSendMail = vi.fn();
const mockEmailLogCreate = vi.fn();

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
      create: (...args) => mockEmailLogCreate(...args),
    },
  },
}));

vi.mock('../src/services/activityService.js', () => ({
  logActivity: vi.fn().mockResolvedValue(null),
}));

import { sendViaProvider } from '../src/services/emailProvider.js';

describe('emailProvider SMTP safety & EmailLog', () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.EMAIL_PROVIDER = 'smtp';
    process.env.SMTP_HOST = 'smtp.gmail.com';
    process.env.SMTP_PORT = '465';
    process.env.SMTP_SECURE = 'true';
    process.env.SMTP_USER = 'info@njspropertygroup.com';
    process.env.SMTP_PASS = 'wrong-pass';
    process.env.RESEND_API_KEY = '';
    mockEmailLogCreate.mockResolvedValue({ id: 101, status: 'FAILED' });
  });

  afterEach(() => {
    process.env = { ...prevEnv };
  });

  it('never throws on wrong SMTP_PASS and writes an EmailLog row', async () => {
    mockSendMail.mockRejectedValueOnce(new Error('Invalid login: 535-5.7.8 Username and Password not accepted'));

    const res = await sendViaProvider({
      from: 'NJS Property Group <info@njspropertygroup.com>',
      to: 'client@example.com',
      subject: 'Test Subject',
      html: '<p>Hello</p>',
    });

    expect(res.success).toBe(false);
    expect(res.error).toContain('Invalid login');
    expect(res.emailLogId).toBe(101);
    expect(mockEmailLogCreate).toHaveBeenCalledTimes(1);
    expect(mockEmailLogCreate.mock.calls[0][0].data.templateKey).toBe('GENERAL');
  });

  it('sends via Gmail REST API when EMAIL_PROVIDER=gmail_api and logs SENT', async () => {
    process.env.EMAIL_PROVIDER = 'gmail_api';
    process.env.GMAIL_USER = 'info@njspropertygroup.com';
    process.env.GMAIL_CLIENT_ID = 'test-client-id';
    process.env.GMAIL_CLIENT_SECRET = 'test-client-secret';
    process.env.GMAIL_REFRESH_TOKEN = 'test-refresh-token';

    mockSendMail.mockResolvedValueOnce({ message: Buffer.from('Subject: Test\r\n\r\nHello') });
    mockEmailLogCreate.mockResolvedValueOnce({ id: 202, status: 'SENT' });

    const origFetch = global.fetch;
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'ya29.test-token', expires_in: 3600 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'gmail-msg-123' }),
      });
    global.fetch = mockFetch;

    try {
      const res = await sendViaProvider({
        from: 'NJS Property Group <info@njspropertygroup.com>',
        to: 'client@example.com',
        subject: 'Gmail API Test',
        html: '<p>Hello Gmail API</p>',
      });

      expect(res.success).toBe(true);
      expect(res.provider).toBe('gmail_api');
      expect(res.messageId).toBe('gmail-msg-123');
      expect(res.emailLogId).toBe(202);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch.mock.calls[0][0]).toBe('https://oauth2.googleapis.com/token');
      expect(mockFetch.mock.calls[1][0]).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    } finally {
      global.fetch = origFetch;
    }
  });
});
