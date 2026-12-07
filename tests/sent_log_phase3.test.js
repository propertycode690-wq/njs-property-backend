import { describe, it, expect, vi, beforeEach } from 'vitest';

let store;
const resetStore = () => {
  const now = new Date();
  store = {
    leads: [
      {
        id: 101,
        reference: 'LSD-2026-0101',
        clientName: 'Alice Henderson',
        propertyAddress: '',
        postcode: 'UB8 1HE',
      },
      {
        id: 102,
        reference: 'LSD-2026-0102',
        clientName: 'Bob Patel',
        propertyAddress: '22 High Street',
        postcode: 'W5 2AA',
      },
    ],
    jobs: [
      {
        id: 201,
        reference: 'JOB-2026-0201',
        clientName: 'Clara Davies',
        propertyAddress: '5 Park Road',
        postcode: 'SW1A 1AA',
      },
    ],
    emailLogs: [
      {
        id: 1,
        leadId: 101,
        jobId: null,
        recipientEmail: 'alice@example.invalid',
        recipientRole: 'CUSTOMER',
        templateKey: 'STAGE_1_WELCOME_LEVEL_2',
        dedupeKey: 'STAGE_1_WELCOME:lead:101',
        status: 'SENT',
        provider: 'gmail_api',
        subject: 'Your RICS Level 2 Home Survey | UB8 1HE',
        htmlBody: '<p>Welcome Alice</p>',
        errorMessage: null,
        sentAt: new Date(now.getTime() - 1000 * 60 * 10),
      },
      {
        id: 2,
        leadId: 102,
        jobId: null,
        recipientEmail: 'bob@example.invalid',
        recipientRole: 'CUSTOMER',
        templateKey: 'STAGE_1_WELCOME_UNMAPPED',
        dedupeKey: 'STAGE_1_WELCOME:lead:102',
        status: 'FAILED',
        provider: 'dispatch_blocked',
        subject: 'Welcome Email Blocked — Manual Service Review Required',
        htmlBody: null,
        errorMessage: 'NO_APPROVED_TEMPLATE_FOR_SERVICE',
        sentAt: new Date(now.getTime() - 1000 * 60 * 20),
      },
      {
        id: 3,
        leadId: 101,
        jobId: null,
        recipientEmail: 'bounced@example.invalid',
        recipientRole: 'CUSTOMER',
        templateKey: 'STAGE_1_WELCOME_LEVEL_2',
        dedupeKey: 'STAGE_1_WELCOME:lead:101:bounced',
        status: 'BOUNCED',
        provider: 'resend',
        subject: 'Bounced Welcome',
        htmlBody: '<p>Bounced</p>',
        bouncedAt: new Date(now.getTime() - 1000 * 60 * 25),
        sentAt: new Date(now.getTime() - 1000 * 60 * 30),
      },
      {
        id: 4,
        leadId: 102,
        jobId: null,
        recipientEmail: 'complained@example.invalid',
        recipientRole: 'CUSTOMER',
        templateKey: 'STAGE_1_WELCOME_VALUATION',
        dedupeKey: 'STAGE_1_WELCOME:lead:102:complained',
        status: 'COMPLAINED',
        provider: 'resend',
        subject: 'Complained Welcome',
        htmlBody: '<p>Complained</p>',
        complainedAt: new Date(now.getTime() - 1000 * 60 * 35),
        sentAt: new Date(now.getTime() - 1000 * 60 * 40),
      },
      {
        id: 5,
        leadId: 101,
        jobId: null,
        recipientEmail: 'queued@example.invalid',
        recipientRole: 'CUSTOMER',
        templateKey: 'STAGE_1_WELCOME_LEVEL_2',
        dedupeKey: 'STAGE_1_WELCOME:lead:101:queued',
        status: 'QUEUED',
        provider: 'pending',
        subject: 'Queued Welcome',
        htmlBody: null,
        sentAt: new Date(now.getTime() - 1000 * 60 * 50),
      },
      {
        id: 6,
        leadId: null,
        jobId: 201,
        recipientEmail: 'clara@example.invalid',
        recipientRole: 'CUSTOMER',
        templateKey: 'STAGE_2_QUOTE_ISSUED',
        dedupeKey: 'STAGE_2_QUOTE_ISSUED:quote:201',
        status: 'DELIVERED',
        provider: 'resend',
        subject: 'Official RICS Home Survey Quotation',
        htmlBody: '<p>Quote HTML</p>',
        deliveredAt: new Date(now.getTime() - 1000 * 60 * 55),
        sentAt: new Date(now.getTime() - 1000 * 60 * 60),
      },
      {
        id: 7,
        leadId: null,
        jobId: 201,
        recipientEmail: 'clara@example.invalid',
        recipientRole: 'CUSTOMER',
        templateKey: 'STAGE_2_QUOTE_ISSUED',
        dedupeKey: 'STAGE_2_QUOTE_ISSUED:quote:201:opened',
        status: 'OPENED',
        provider: 'resend',
        subject: 'Opened Quote',
        htmlBody: '<p>Opened</p>',
        openedAt: new Date(now.getTime() - 1000 * 60 * 65),
        sentAt: new Date(now.getTime() - 1000 * 60 * 70),
      },
      {
        id: 8,
        leadId: null,
        jobId: 201,
        recipientEmail: 'clara@example.invalid',
        recipientRole: 'CUSTOMER',
        templateKey: 'STAGE_2_QUOTE_ISSUED',
        dedupeKey: 'STAGE_2_QUOTE_ISSUED:quote:201:clicked',
        status: 'CLICKED',
        provider: 'resend',
        subject: 'Clicked Quote',
        htmlBody: '<p>Clicked</p>',
        clickedAt: new Date(now.getTime() - 1000 * 60 * 75),
        sentAt: new Date(now.getTime() - 1000 * 60 * 80),
      },
      {
        id: 9,
        leadId: 101,
        jobId: null,
        recipientEmail: 'admin@example.invalid',
        recipientRole: 'ADMIN',
        templateKey: 'ADMIN_ALERT',
        dedupeKey: 'admin-alert-9',
        status: 'SENT',
        provider: 'smtp',
        subject: 'Admin Notification',
        htmlBody: '<p>Internal</p>',
        sentAt: new Date(now.getTime() - 1000 * 60 * 5),
      },
    ],
  };
};

function matchesWhere(row, where) {
  if (!where) return true;
  if (where.sentAt) {
    const t = new Date(row.sentAt).getTime();
    if (where.sentAt.gte && t < where.sentAt.gte.getTime()) return false;
    if (where.sentAt.lte && t > where.sentAt.lte.getTime()) return false;
  }
  if (where.status && row.status !== where.status) return false;
  if (where.recipientRole === null && row.recipientRole !== null) return false;
  if (where.recipientRole && typeof where.recipientRole === 'object' && where.recipientRole.not !== undefined) {
    if (row.recipientRole === where.recipientRole.not) return false;
  }
  if (where.leadId?.in && !where.leadId.in.includes(row.leadId)) return false;
  if (where.jobId?.in && !where.jobId.in.includes(row.jobId)) return false;
  if (where.recipientEmail?.contains && !String(row.recipientEmail || '').toLowerCase().includes(where.recipientEmail.contains.toLowerCase())) {
    return false;
  }
  if (where.subject?.contains && !String(row.subject || '').toLowerCase().includes(where.subject.contains.toLowerCase())) {
    return false;
  }
  if (where.templateKey?.contains && !String(row.templateKey || '').toLowerCase().includes(where.templateKey.contains.toLowerCase())) {
    return false;
  }
  if (where.dedupeKey?.contains && !String(row.dedupeKey || '').toLowerCase().includes(where.dedupeKey.contains.toLowerCase())) {
    return false;
  }
  if (where.OR && !where.OR.some((sub) => matchesWhere(row, sub))) return false;
  if (where.AND && !where.AND.every((sub) => matchesWhere(row, sub))) return false;
  return true;
}

vi.mock('../src/config/db.js', () => ({
  prisma: {
    emailLog: {
      count: vi.fn(async ({ where }) => store.emailLogs.filter((r) => matchesWhere(r, where)).length),
      findMany: vi.fn(async ({ where, orderBy, skip = 0, take = 20 }) => {
        let rows = store.emailLogs.filter((r) => matchesWhere(r, where));
        if (orderBy?.sentAt === 'desc') {
          rows = rows.sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt));
        }
        return rows.slice(skip, skip + take);
      }),
    },
    lead: {
      findMany: vi.fn(async ({ where, take = 500 }) => {
        let rows = store.leads;
        if (where?.id?.in) {
          rows = rows.filter((l) => where.id.in.includes(l.id));
        }
        if (where?.OR) {
          rows = rows.filter((l) =>
            where.OR.some((cond) => {
              if (cond.clientName?.contains) {
                return l.clientName.toLowerCase().includes(cond.clientName.contains.toLowerCase());
              }
              if (cond.reference?.contains) {
                return l.reference.toLowerCase().includes(cond.reference.contains.toLowerCase());
              }
              return false;
            })
          );
        }
        return rows.slice(0, take);
      }),
    },
    job: {
      findMany: vi.fn(async ({ where, take = 500 }) => {
        let rows = store.jobs;
        if (where?.id?.in) {
          rows = rows.filter((j) => where.id.in.includes(j.id));
        }
        if (where?.OR) {
          rows = rows.filter((j) =>
            where.OR.some((cond) => {
              if (cond.clientName?.contains) {
                return j.clientName.toLowerCase().includes(cond.clientName.contains.toLowerCase());
              }
              if (cond.reference?.contains) {
                return j.reference.toLowerCase().includes(cond.reference.contains.toLowerCase());
              }
              return false;
            })
          );
        }
        return rows.slice(0, take);
      }),
    },
  },
}));

import { getSentLog, resolveSentLogDisplayStatus } from '../src/services/dashboardHistoryService.js';

describe('Phase 3 — Sent Email Log Backend (getSentLog)', () => {
  beforeEach(() => {
    resetStore();
    vi.clearAllMocks();
  });

  it('1. Maps all 8 EmailLog statuses accurately and never maps BOUNCED, COMPLAINED, QUEUED, or FAILED as Sent', async () => {
    expect(resolveSentLogDisplayStatus({ status: 'QUEUED' })).toBe('Queued');
    expect(resolveSentLogDisplayStatus({ status: 'SENT' })).toBe('Sent');
    expect(resolveSentLogDisplayStatus({ status: 'DELIVERED' })).toBe('Delivered');
    expect(resolveSentLogDisplayStatus({ status: 'OPENED' })).toBe('Opened');
    expect(resolveSentLogDisplayStatus({ status: 'CLICKED' })).toBe('Clicked');
    expect(resolveSentLogDisplayStatus({ status: 'BOUNCED' })).toBe('Bounced');
    expect(resolveSentLogDisplayStatus({ status: 'COMPLAINED' })).toBe('Complained');
    expect(resolveSentLogDisplayStatus({ status: 'FAILED' })).toBe('Failed');

    // Timestamp-based escalation + bounced/complained overriding SENT
    expect(resolveSentLogDisplayStatus({ status: 'SENT', bouncedAt: new Date() })).toBe('Bounced');
    expect(resolveSentLogDisplayStatus({ status: 'SENT', complainedAt: new Date() })).toBe('Complained');
    expect(resolveSentLogDisplayStatus({ status: 'SENT', clickedAt: new Date() })).toBe('Clicked');
    expect(resolveSentLogDisplayStatus({ status: 'SENT', openedAt: new Date() })).toBe('Opened');
    expect(resolveSentLogDisplayStatus({ status: 'SENT', deliveredAt: new Date() })).toBe('Delivered');

    const result = await getSentLog({ range: 'all', pageSize: 50 });
    const byId = Object.fromEntries(result.items.map((item) => [item.id, item]));

    expect(byId[1].status).toBe('Sent');
    expect(byId[2].status).toBe('Failed');
    expect(byId[3].status).toBe('Bounced');
    expect(byId[4].status).toBe('Complained');
    expect(byId[5].status).toBe('Queued');
    expect(byId[6].status).toBe('Delivered');
    expect(byId[7].status).toBe('Opened');
    expect(byId[8].status).toBe('Clicked');

    // ADMIN logs must remain excluded
    expect(byId[9]).toBeUndefined();
  });

  it('2. Includes leadId, recipientName, reference, htmlBody, provider, and fallback postcode for LSD leads', async () => {
    const result = await getSentLog({ range: 'all', pageSize: 50 });
    const aliceLog = result.items.find((i) => i.id === 1);
    const bobBlockedLog = result.items.find((i) => i.id === 2);

    expect(aliceLog).toMatchObject({
      id: 1,
      leadId: 101,
      jobId: null,
      customer: 'Alice Henderson',
      recipientEmail: 'alice@example.invalid',
      reference: 'LSD-2026-0101',
      propertyAddress: 'UB8 1HE',
      templateKey: 'STAGE_1_WELCOME_LEVEL_2',
      provider: 'gmail_api',
      status: 'Sent',
      rawStatus: 'SENT',
      subject: 'Your RICS Level 2 Home Survey | UB8 1HE',
      htmlBody: '<p>Welcome Alice</p>',
      errorMessage: null,
    });
    expect(aliceLog.sentAt).toBeTruthy();

    expect(bobBlockedLog).toMatchObject({
      id: 2,
      leadId: 102,
      jobId: null,
      customer: 'Bob Patel',
      recipientEmail: 'bob@example.invalid',
      reference: 'LSD-2026-0102',
      propertyAddress: '22 High Street',
      type: 'Welcome email',
      status: 'Failed',
      rawStatus: 'FAILED',
      provider: 'dispatch_blocked',
      errorMessage: 'NO_APPROVED_TEMPLATE_FOR_SERVICE',
    });
  });

  it('3. Searches by Lead.clientName, LSD Lead.reference, recipientEmail, and subject', async () => {
    const byName = await getSentLog({ range: 'all', search: 'Alice Henderson' });
    expect(byName.items.length).toBeGreaterThan(0);
    expect(byName.items.every((i) => i.leadId === 101)).toBe(true);

    const byLsdRef = await getSentLog({ range: 'all', search: 'LSD-2026-0102' });
    expect(byLsdRef.items.length).toBeGreaterThan(0);
    expect(byLsdRef.items.every((i) => i.leadId === 102)).toBe(true);

    const byEmail = await getSentLog({ range: 'all', search: 'bob@example.invalid' });
    expect(byEmail.items.map((i) => i.id)).toEqual([2]);

    const bySubject = await getSentLog({ range: 'all', search: 'Official RICS Home Survey Quotation' });
    expect(bySubject.items.map((i) => i.id)).toEqual([6]);
  });

  it('4. Preserves type filter, status filter, combined type+search filter, and pagination', async () => {
    const welcomeOnly = await getSentLog({ range: 'all', type: 'welcome' });
    expect(welcomeOnly.items.map((i) => i.id).sort()).toEqual([1, 2, 3, 4, 5]);

    const bouncedOnly = await getSentLog({ range: 'all', status: 'BOUNCED' });
    expect(bouncedOnly.items.map((i) => i.id)).toEqual([3]);
    expect(bouncedOnly.items[0].status).toBe('Bounced');

    const combined = await getSentLog({ range: 'all', type: 'welcome', search: 'LSD-2026-0102' });
    expect(combined.items.map((i) => i.id).sort()).toEqual([2, 4]);

    const page1 = await getSentLog({ range: 'all', page: 1, pageSize: 3 });
    const page2 = await getSentLog({ range: 'all', page: 2, pageSize: 3 });
    expect(page1.total).toBe(8);
    expect(page1.totalPages).toBe(3);
    expect(page1.items).toHaveLength(3);
    expect(page2.items).toHaveLength(3);
    expect(page1.items[0].id).not.toBe(page2.items[0].id);
  });
});
