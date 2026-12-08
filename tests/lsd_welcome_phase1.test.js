import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// In-memory stateful store simulating Prisma tables for Phase 1 tests
let store;
const resetStore = () => {
  store = {
    nextLeadId: 1,
    nextEmailLogId: 1,
    nextNotifId: 1,
    leads: [],
    leadSourceData: [],
    emailLogs: [],
    emailTemplates: [
      {
        stageKey: 'STAGE_1_WELCOME_LEVEL_2',
        name: 'Stage 1 Welcome — RICS Level 2 Home Survey',
        subject: 'Your RICS Level 2 Home Survey | {{propertyAddress}}',
        bodyHtml: '<p>Dear {{customerFirstName}}, {{propertyAddress}} {{activationBlock}} {{sampleReportSentence}} {{phoneMain}} {{loginToBookButton}}</p>',
        enabled: true,
      },
      {
        stageKey: 'STAGE_1_WELCOME_VALUATION',
        name: 'Stage 1 Welcome — RICS Red Book Valuation',
        subject: 'Your RICS Red Book Valuation | {{propertyAddress}}',
        bodyHtml: '<p>Dear {{customerFirstName}}, {{propertyAddress}} {{activationBlock}} {{sampleReportSentence}} {{phoneMain}} {{loginToBookButton}}</p>',
        enabled: true,
      },
    ],
    notifications: [],
    systemSettings: [],
    callLogs: [],
    stageEmailAttachments: [],
  };
};

const mockSendViaProvider = vi.fn();
const mockNotifyAdmins = vi.fn().mockResolvedValue({ notified: true, emailSent: true });
const mockEnsureCustomerUser = vi.fn().mockResolvedValue({
  id: 501,
  email: 'test@example.invalid',
  name: 'Test LSD Customer',
  status: 'PENDING',
  tokenVersion: 0,
});
const mockHandleFailedEmail = vi.fn().mockResolvedValue({ success: false, emailSent: false });

vi.mock('../src/config/db.js', () => {
  const emailLogApi = {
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
    updateMany: vi.fn(async ({ where, data }) => {
      let count = 0;
      store.emailLogs = store.emailLogs.map((r) => {
        const matchId = where.id === undefined || r.id === where.id;
        const matchStatus = where.status === undefined || r.status === where.status;
        if (matchId && matchStatus) {
          count += 1;
          return { ...r, ...data };
        }
        return r;
      });
      return { count };
    }),
    delete: vi.fn(async ({ where }) => {
      const idx = store.emailLogs.findIndex((r) => r.id === where.id);
      if (idx < 0) throw new Error('EmailLog not found');
      const [removed] = store.emailLogs.splice(idx, 1);
      return removed;
    }),
  };

  const leadApi = {
    findFirst: vi.fn(async ({ where }) => {
      return (
        store.leads.find((l) => {
          if (where.source && l.source !== where.source) return false;
          if (where.externalRef && l.externalRef !== where.externalRef) return false;
          if (where.OR) {
            const orMatch = where.OR.some((cond) => {
              if (cond.clientEmail && l.clientEmail === cond.clientEmail) return true;
              if (cond.clientPhone && cond.postcode && l.clientPhone === cond.clientPhone && l.postcode === cond.postcode) return true;
              return false;
            });
            if (!orMatch) return false;
          }
          return true;
        }) || null
      );
    }),
    create: vi.fn(async ({ data }) => {
      const row = { id: store.nextLeadId++, createdAt: new Date(), ...data };
      store.leads.push(row);
      return row;
    }),
  };

  const txObj = {
    lead: leadApi,
    leadSourceData: {
      create: vi.fn(async ({ data }) => {
        store.leadSourceData.push(data);
        return data;
      }),
    },
    emailLog: emailLogApi,
  };

  return {
    prisma: {
      lead: leadApi,
      leadSourceData: txObj.leadSourceData,
      emailLog: emailLogApi,
      emailTemplate: {
        findUnique: vi.fn(async ({ where }) => store.emailTemplates.find((t) => t.stageKey === where.stageKey) || null),
        create: vi.fn(async ({ data }) => {
          store.emailTemplates.push(data);
          return data;
        }),
      },
      notification: {
        create: vi.fn(async ({ data }) => {
          const row = { id: store.nextNotifId++, ...data };
          store.notifications.push(row);
          return row;
        }),
      },
      systemSetting: {
        findUnique: vi.fn(async ({ where }) => store.systemSettings.find((s) => s.key === where.key) || null),
      },
      callLog: {
        create: vi.fn(async ({ data }) => {
          store.callLogs.push(data);
          return data;
        }),
      },
      stageEmailAttachment: {
        findMany: vi.fn(async () => store.stageEmailAttachments),
      },
      $transaction: vi.fn(async (arg) => {
        if (typeof arg === 'function') return arg(txObj);
        return Promise.all(arg);
      }),
    },
  };
});

vi.mock('../src/services/emailProvider.js', () => ({
  sendViaProvider: (...args) => mockSendViaProvider(...args),
  maskSensitiveLinks: (html) => html,
}));

vi.mock('../src/services/emailService.js', () => ({
  buildEmailHeader: () => '<header>NJS</header>',
  buildEmailFooter: () => '<footer>NJS</footer>',
  escapeHtml: (v = '') => String(v),
  getFrontendBaseUrl: () => 'http://localhost:5175',
  handleUnconfiguredOrFailedEmail: (...args) => mockHandleFailedEmail(...args),
}));

vi.mock('../src/config/companyConfig.js', () => ({
  getCompanyConfig: vi.fn().mockResolvedValue({
    phoneMain: '0333 305 2777',
    emailInfo: 'info@njspropertygroup.com',
    displayAddress: 'The Belmont, Uxbridge',
  }),
}));

vi.mock('../src/services/customerUserService.js', () => ({
  ensureCustomerUser: (...args) => mockEnsureCustomerUser(...args),
  ensureContactRecord: vi.fn(async () => ({ id: 1 })),
  generateActivationToken: () => 'mock-activation-token',
}));

vi.mock('../src/services/adminNotificationService.js', () => ({
  notifyAdmins: (...args) => mockNotifyAdmins(...args),
}));

vi.mock('../src/utils/references.js', () => ({
  generateLeadReference: vi.fn(async (prefix = 'LSD') => `${prefix}-2026-${String(store.nextLeadId + 100).padStart(4, '0')}`),
}));

import { ingestLsdWebhookV02 } from '../src/services/lsdIngestionService.js';
import { sendStage1WelcomeEmail } from '../src/services/twoStageEmailService.js';

describe('Phase 1 — LSD Inbound Lead & Welcome Email Automation', () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    resetStore();
    vi.clearAllMocks();
    delete process.env.LSD_TEST_MODE;
    delete process.env.LSD_ACCOUNT_IDS;

    // Simulate sendViaProvider writing its own EmailLog row (just like real emailProvider.js)
    mockSendViaProvider.mockImplementation(async (opts) => {
      const created = {
        id: store.nextEmailLogId++,
        jobId: opts.jobId || null,
        leadId: opts.leadId || null,
        recipientEmail: opts.to,
        recipientRole: opts.recipientRole || 'CUSTOMER',
        templateKey: opts.templateKey || 'GENERAL',
        dedupeKey: opts.dedupeKey,
        status: 'SENT',
        provider: 'gmail_api',
        providerId: 'msg-ok-1',
        subject: opts.subject,
        htmlBody: opts.html,
        errorMessage: null,
        sentAt: new Date(),
      };
      store.emailLogs.push(created);
      return { success: true, provider: 'gmail_api', messageId: 'msg-ok-1', emailLogId: created.id };
    });
  });

  afterEach(() => {
    process.env = { ...prevEnv };
  });

  it('1. Valid mapped LSD lead creates Lead and dispatches Welcome Email with EmailLog', async () => {
    const res = await ingestLsdWebhookV02({
      id: 'LSD-EXT-1001',
      first_name: 'Test',
      last_name: 'Customer',
      email: 'test@example.invalid',
      telephone: '07700900111',
      postcode: 'UB8 1HE',
      service: 'Homebuyer Survey',
    });

    expect(res.duplicate).toBe(false);
    expect(res.emailSent).toBe(true);
    expect(res.lead.needsReview).toBe(false);
    expect(mockSendViaProvider).toHaveBeenCalledTimes(1);
    expect(store.emailLogs).toHaveLength(1);
    expect(store.emailLogs[0]).toMatchObject({
      leadId: res.lead.id,
      recipientEmail: 'test@example.invalid',
      templateKey: 'STAGE_1_WELCOME_LEVEL_2',
      status: 'SENT',
      dedupeKey: `STAGE_1_WELCOME:lead:${res.lead.id}`,
    });
  });

  it('2. "Home Survey and Valuation" preserves Lead (needsReview=true), blocks dispatch, logs FAILED with NO_APPROVED_TEMPLATE_FOR_SERVICE, and notifies Admin', async () => {
    const res = await ingestLsdWebhookV02({
      id: 'LSD-EXT-1002',
      first_name: 'Test',
      last_name: 'Ambiguous',
      email: 'test@example.invalid',
      telephone: '07700900112',
      postcode: 'W5 2AA',
      service: 'Home Survey and Valuation',
    });

    expect(res.lead.id).toBeTruthy();
    expect(res.lead.needsReview).toBe(true);
    expect(res.processingResult).toBe('FLAGGED');
    expect(res.emailSent).toBe(false);
    expect(mockSendViaProvider).not.toHaveBeenCalled();

    expect(store.emailLogs).toHaveLength(1);
    expect(store.emailLogs[0]).toMatchObject({
      leadId: res.lead.id,
      recipientEmail: 'test@example.invalid',
      templateKey: 'STAGE_1_WELCOME_UNMAPPED',
      status: 'FAILED',
      provider: 'dispatch_blocked',
    });
    expect(store.emailLogs[0].errorMessage).toContain('NO_APPROVED_TEMPLATE_FOR_SERVICE');
    expect(store.notifications.some((n) => n.title.includes('Manual service/template review required'))).toBe(true);
  });

  it('3. Unknown LSD service preserves Lead (needsReview=true), blocks dispatch, and logs FAILED dispatch_blocked', async () => {
    const res = await ingestLsdWebhookV02({
      id: 'LSD-EXT-1003',
      first_name: 'Test',
      last_name: 'UnknownService',
      email: 'test@example.invalid',
      telephone: '07700900113',
      postcode: 'SW1A 1AA',
      service: 'Unrecognized Mystery Survey',
    });

    expect(res.lead.needsReview).toBe(true);
    expect(res.emailSent).toBe(false);
    expect(mockSendViaProvider).not.toHaveBeenCalled();
    expect(store.emailLogs).toHaveLength(1);
    expect(store.emailLogs[0].status).toBe('FAILED');
    expect(store.emailLogs[0].provider).toBe('dispatch_blocked');
    expect(store.emailLogs[0].errorMessage).toContain('NO_APPROVED_TEMPLATE_FOR_SERVICE');
  });

  it('4 & 5. Missing or invalid email creates Lead (needsReview=true) safely with no EmailLog', async () => {
    const missing = await ingestLsdWebhookV02({
      id: 'LSD-EXT-1004',
      first_name: 'No',
      last_name: 'Email',
      email: '',
      postcode: 'UB8 1HE',
      service: 'Homebuyer Survey',
    });
    const invalid = await ingestLsdWebhookV02({
      id: 'LSD-EXT-1005',
      first_name: 'Bad',
      last_name: 'Email',
      email: 'invalid-email-address',
      postcode: 'UB8 1HE',
      service: 'Homebuyer Survey',
    });

    expect(missing.lead.needsReview).toBe(true);
    expect(missing.lead.clientEmail).toBeNull();
    expect(missing.emailSent).toBe(false);
    expect(invalid.lead.needsReview).toBe(true);
    expect(invalid.lead.clientEmail).toBeNull();
    expect(invalid.emailSent).toBe(false);
    expect(mockSendViaProvider).not.toHaveBeenCalled();
    expect(store.emailLogs).toHaveLength(0);
  });

  it('6. Exact duplicate externalRef does not create a second Lead or duplicate EmailLog', async () => {
    const payload = {
      id: 'LSD-EXT-1006',
      first_name: 'Dup',
      last_name: 'Ref',
      email: 'test@example.invalid',
      telephone: '07700900114',
      postcode: 'UB8 1HE',
      service: 'Homebuyer Survey',
    };
    const first = await ingestLsdWebhookV02(payload);
    const second = await ingestLsdWebhookV02(payload);

    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.emailSent).toBe(false);
    expect(store.leads).toHaveLength(1);
    expect(store.emailLogs).toHaveLength(1);
    expect(mockSendViaProvider).toHaveBeenCalledTimes(1);
  });

  it('7. Soft duplicate (same email, new externalRef) links possibleDuplicateLeadId and sends Welcome Email for new Lead', async () => {
    const first = await ingestLsdWebhookV02({
      id: 'LSD-EXT-1007A',
      first_name: 'Soft',
      last_name: 'Dup',
      email: 'test@example.invalid',
      telephone: '07700900115',
      postcode: 'UB8 1HE',
      service: 'Homebuyer Survey',
    });
    const second = await ingestLsdWebhookV02({
      id: 'LSD-EXT-1007B',
      first_name: 'Soft',
      last_name: 'Dup',
      email: 'test@example.invalid',
      telephone: '07700900115',
      postcode: 'W5 2AA',
      service: 'Homebuyer Survey',
    });

    expect(second.duplicate).toBe(false);
    expect(second.lead.possibleDuplicateLeadId).toBe(first.lead.id);
    expect(second.emailSent).toBe(true);
    expect(store.emailLogs).toHaveLength(2);
  });

  it('8, 9 & 10. Test mode, duff=1, and duplicate=1 leads suppress Welcome Email cleanly', async () => {
    process.env.LSD_TEST_MODE = 'true';
    const testModeRes = await ingestLsdWebhookV02({
      id: 'LSD-EXT-TEST',
      first_name: 'Test',
      last_name: 'Mode',
      email: 'test@example.invalid',
      postcode: 'UB8 1HE',
      service: 'Homebuyer Survey',
    });
    delete process.env.LSD_TEST_MODE;

    const duffRes = await ingestLsdWebhookV02({
      id: 'LSD-EXT-DUFF',
      first_name: 'Duff',
      last_name: 'Lead',
      email: 'test@example.invalid',
      postcode: 'UB8 1HE',
      service: 'Homebuyer Survey',
      duff: 1,
    });
    const dupFlagRes = await ingestLsdWebhookV02({
      id: 'LSD-EXT-DUPFLAG',
      first_name: 'DupFlag',
      last_name: 'Lead',
      email: 'test@example.invalid',
      postcode: 'UB8 1HE',
      service: 'Homebuyer Survey',
      duplicate: 1,
    });

    expect(testModeRes.isTestLead).toBe(true);
    expect(testModeRes.emailSent).toBe(false);
    expect(duffRes.emailSent).toBe(false);
    expect(dupFlagRes.emailSent).toBe(false);
    expect(mockSendViaProvider).not.toHaveBeenCalled();
  });

  it('11. Pre-dispatch template rendering failure logs FAILED EmailLog with PRE_DISPATCH_ERROR and preserves leadId', async () => {
    store.emailTemplates[0].bodyHtml = '<p>Hello {{unresolvedCustomVar}}</p>';

    const res = await ingestLsdWebhookV02({
      id: 'LSD-EXT-1011',
      first_name: 'Render',
      last_name: 'Fail',
      email: 'test@example.invalid',
      telephone: '07700900116',
      postcode: 'UB8 1HE',
      service: 'Homebuyer Survey',
    });

    expect(res.emailSent).toBe(false);
    expect(mockSendViaProvider).not.toHaveBeenCalled();
    expect(store.emailLogs).toHaveLength(1);
    expect(store.emailLogs[0]).toMatchObject({
      leadId: res.lead.id,
      recipientEmail: 'test@example.invalid',
      templateKey: 'STAGE_1_WELCOME_LEVEL_2',
      status: 'FAILED',
      provider: 'pre_dispatch',
    });
    expect(store.emailLogs[0].errorMessage).toContain('PRE_DISPATCH_ERROR');
  });

  it('12 & 13. Provider failure logs FAILED, and subsequent retry claims FAILED -> SENT with zero duplicate rows', async () => {
    mockSendViaProvider.mockImplementationOnce(async (opts) => {
      const created = {
        id: store.nextEmailLogId++,
        leadId: opts.leadId || null,
        recipientEmail: opts.to,
        recipientRole: 'CUSTOMER',
        templateKey: opts.templateKey,
        dedupeKey: opts.dedupeKey,
        status: 'FAILED',
        provider: 'smtp',
        providerId: null,
        subject: opts.subject,
        htmlBody: opts.html,
        errorMessage: 'SMTP connection timeout',
        sentAt: new Date(),
      };
      store.emailLogs.push(created);
      return { success: false, provider: 'smtp', error: 'SMTP connection timeout', emailLogId: created.id };
    });

    const first = await ingestLsdWebhookV02({
      id: 'LSD-EXT-1012',
      first_name: 'Retry',
      last_name: 'Lead',
      email: 'test@example.invalid',
      telephone: '07700900117',
      postcode: 'UB8 1HE',
      service: 'Homebuyer Survey',
    });

    expect(first.emailSent).toBe(false);
    expect(store.emailLogs).toHaveLength(1);
    expect(store.emailLogs[0].status).toBe('FAILED');
    expect(store.emailLogs[0].provider).toBe('smtp');

    // Retry same lead without force=true
    const retryRes = await sendStage1WelcomeEmail({ lead: first.lead });
    expect(retryRes.sent).toBe(true);
    expect(mockSendViaProvider).toHaveBeenCalledTimes(2);
    expect(store.emailLogs).toHaveLength(1);
    expect(store.emailLogs[0]).toMatchObject({
      leadId: first.lead.id,
      status: 'SENT',
      provider: 'gmail_api',
      dedupeKey: `STAGE_1_WELCOME:lead:${first.lead.id}`,
    });
  });

  it('14. Already SENT Welcome Email remains deduplicated on subsequent non-forced calls', async () => {
    const first = await ingestLsdWebhookV02({
      id: 'LSD-EXT-1014',
      first_name: 'Sent',
      last_name: 'Dedupe',
      email: 'test@example.invalid',
      telephone: '07700900118',
      postcode: 'UB8 1HE',
      service: 'Homebuyer Survey',
    });
    expect(first.emailSent).toBe(true);

    const second = await sendStage1WelcomeEmail({ lead: first.lead });
    expect(second.sent).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(mockSendViaProvider).toHaveBeenCalledTimes(1);
    expect(store.emailLogs).toHaveLength(1);
  });

  it('15. Concurrent duplicate retry attempts send at most ONE email', async () => {
    store.emailLogs.push({
      id: store.nextEmailLogId++,
      leadId: 99,
      recipientEmail: 'test@example.invalid',
      recipientRole: 'CUSTOMER',
      templateKey: 'STAGE_1_WELCOME_LEVEL_2',
      dedupeKey: 'STAGE_1_WELCOME:lead:99',
      status: 'FAILED',
      provider: 'smtp',
      subject: 'Failed earlier',
      errorMessage: 'Transient error',
      sentAt: new Date(),
    });

    const lead = {
      id: 99,
      reference: 'LSD-2026-0099',
      clientName: 'Concurrent Test',
      clientEmail: 'test@example.invalid',
      clientPhone: '07700900119',
      propertyAddress: '',
      postcode: 'UB8 1HE',
      serviceType: 'Level 2 Home Survey',
      source: 'Local Surveyors Direct',
    };

    const [r1, r2] = await Promise.all([
      sendStage1WelcomeEmail({ lead }),
      sendStage1WelcomeEmail({ lead }),
    ]);

    const sentCount = [r1, r2].filter((r) => r.sent).length;
    const dedupedCount = [r1, r2].filter((r) => r.deduplicated).length;
    expect(sentCount).toBe(1);
    expect(dedupedCount).toBe(1);
    expect(mockSendViaProvider).toHaveBeenCalledTimes(1);
  });

  it('16. Non-LSD Website Valuation lead still dispatches STAGE_1_WELCOME_VALUATION unchanged', async () => {
    const websiteLead = {
      id: 200,
      reference: 'NJS-2026-0200',
      clientName: 'Website Client',
      clientEmail: 'test@example.invalid',
      clientPhone: '07700900200',
      propertyAddress: '10 High Street',
      postcode: 'W5 2AA',
      serviceType: 'RICS Red Book Valuation',
      source: 'WEBSITE',
    };

    const res = await sendStage1WelcomeEmail({ lead: websiteLead });
    expect(res.sent).toBe(true);
    expect(res.serviceSlug).toBe('valuation');
    expect(store.emailLogs[0].templateKey).toBe('STAGE_1_WELCOME_VALUATION');
  });
});
