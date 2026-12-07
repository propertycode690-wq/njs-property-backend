import { describe, it, expect, vi, beforeEach } from 'vitest';

const buildDataset = () => {
  const now = Date.now();
  const users = [
    {
      id: 1,
      name: 'Super Admin',
      email: 'admin@njspropertygroup.com',
      role: 'ADMIN',
      status: 'ACTIVE',
      phone: null,
      avatar: null,
      createdAt: new Date(now - 1000 * 60 * 60 * 24 * 30),
    },
  ];

  // Create 120 CUSTOMER / SURVEYOR active users (IDs 2..121)
  for (let i = 2; i <= 121; i += 1) {
    users.push({
      id: i,
      name: i === 50 ? 'Natasha Shergill' : `Client User ${i}`,
      email: i === 50 ? 'natasha@njspropertygroup.com' : `client${i}@example.invalid`,
      role: i % 5 === 0 ? 'SURVEYOR' : 'CUSTOMER',
      status: 'ACTIVE',
      phone: '07700900000',
      avatar: null,
      createdAt: new Date(now - (130 - i) * 60_000),
    });
  }

  // Only users 10 (2 unread) and 50 (0 unread, older msg) have messages
  const messages = [
    {
      id: 1,
      conversationId: 'conv-user-10',
      content: 'Need urgent follow-up on my Level 3 quote',
      createdAt: new Date(now - 1000 * 60 * 5),
      readByAdmin: false,
      readByCustomer: true,
    },
    {
      id: 2,
      conversationId: 'conv-user-10',
      content: 'Hello, can you check my postcode?',
      createdAt: new Date(now - 1000 * 60 * 10),
      readByAdmin: false,
      readByCustomer: true,
    },
    {
      id: 3,
      conversationId: 'conv-user-50',
      content: 'RICS survey protocol & inspection complete',
      createdAt: new Date(now - 1000 * 60 * 60 * 24),
      readByAdmin: true,
      readByCustomer: true,
    },
  ];

  return { users, messages };
};

let dataset;

const matchesWhere = (row, where = {}) => {
  if (!where) return true;
  if (where.id !== undefined) {
    if (typeof where.id === 'number' && row.id !== where.id) return false;
    if (typeof where.id === 'object') {
      if (where.id.in && !where.id.in.includes(row.id)) return false;
      if (where.id.notIn && where.id.notIn.includes(row.id)) return false;
      if (where.id.not !== undefined && row.id === where.id.not) return false;
    }
  }
  if (where.role !== undefined) {
    if (typeof where.role === 'string' && row.role !== where.role) return false;
    if (typeof where.role === 'object' && where.role.in && !where.role.in.includes(row.role)) {
      return false;
    }
  }
  if (where.status !== undefined && row.status !== where.status) return false;
  if (where.OR && Array.isArray(where.OR)) {
    const anyOr = where.OR.some((clause) => {
      if (clause.name?.contains) {
        return (row.name || '').toLowerCase().includes(clause.name.contains.toLowerCase());
      }
      if (clause.email?.contains) {
        return (row.email || '').toLowerCase().includes(clause.email.contains.toLowerCase());
      }
      if (clause.role) {
        return row.role === clause.role;
      }
      return matchesWhere(row, clause);
    });
    if (!anyOr) return false;
  }
  return true;
};

const prismaMock = {
  message: {
    findFirst: vi.fn(async ({ where, orderBy } = {}) => {
      let list = [...dataset.messages];
      if (where?.conversationId) {
        list = list.filter((m) => m.conversationId === where.conversationId);
      }
      if (where?.OR) {
        list = list.filter((m) =>
          where.OR.some((c) => m.conversationId === c.conversationId)
        );
      }
      if (orderBy?.createdAt === 'desc') {
        list.sort((a, b) => b.createdAt - a.createdAt);
      }
      return list[0] || null;
    }),
    count: vi.fn(async ({ where } = {}) => {
      return dataset.messages.filter((m) => {
        if (where?.conversationId && m.conversationId !== where.conversationId) return false;
        if (where?.OR && !where.OR.some((c) => m.conversationId === c.conversationId)) return false;
        if (where?.readByCustomer !== undefined && m.readByCustomer !== where.readByCustomer) {
          return false;
        }
        return true;
      }).length;
    }),
    findMany: vi.fn(async ({ where, orderBy } = {}) => {
      let list = [...dataset.messages];
      if (where?.OR) {
        list = list.filter((m) =>
          where.OR.some((clause) => {
            const prefix = clause.conversationId?.startsWith;
            return prefix ? String(m.conversationId).startsWith(prefix) : true;
          })
        );
      }
      if (orderBy?.createdAt === 'desc') {
        list.sort((a, b) => b.createdAt - a.createdAt);
      }
      return list;
    }),
  },
  user: {
    findMany: vi.fn(async ({ where, orderBy, skip = 0, take } = {}) => {
      let list = dataset.users.filter((u) => matchesWhere(u, where));
      if (Array.isArray(orderBy)) {
        list.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
      }
      if (skip) list = list.slice(skip);
      if (typeof take === 'number') list = list.slice(0, take);
      return list;
    }),
    count: vi.fn(async ({ where } = {}) => {
      return dataset.users.filter((u) => matchesWhere(u, where)).length;
    }),
    findFirst: vi.fn(async ({ where } = {}) => {
      return dataset.users.find((u) => matchesWhere(u, where)) || null;
    }),
  },
};

vi.mock('../src/config/db.js', () => ({ prisma: prismaMock }));
vi.mock('../src/services/emailService.js', () => ({
  sendClientMessageToAdminNotificationEmail: vi.fn(async () => ({})),
  sendAdminReplyToClientNotificationEmail: vi.fn(async () => ({})),
}));
vi.mock('../src/services/adminNotificationService.js', () => ({
  notifyAdmins: vi.fn(async () => ({})),
}));
vi.mock('../src/services/userPresenceService.js', () => ({
  checkIsUserOnline: vi.fn(() => false),
  getUserLastSeen: vi.fn(() => null),
}));

const { getMessageContacts } = await import(
  '../src/controllers/customer/customerMessagesController.js'
);

const createRes = () => {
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
};

describe('getMessageContacts pagination & role isolation', () => {
  beforeEach(() => {
    dataset = buildDataset();
    vi.clearAllMocks();
  });

  it('FLOW 1 (CUSTOMER) stays strictly 1-on-1 isolated with Admin Desk', async () => {
    const req = { user: { id: 10, role: 'CUSTOMER', email: 'client10@example.invalid' }, query: {} };
    const res = createRes();
    const next = vi.fn();

    await getMessageContacts(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.body.data.contacts).toHaveLength(1);
    expect(res.body.data.contacts[0].id).toBe('conv-user-10');
    expect(res.body.data.contacts[0].name).toBe('NJS Operations & Admin Desk');
    expect(res.body.data.totalAll).toBe(1);
    expect(res.body.data.hasMore).toBe(false);
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it('FLOW 2 (SURVEYOR) stays strictly 1-on-1 isolated with Dispatch Desk', async () => {
    const req = { user: { id: 50, role: 'SURVEYOR', email: 'natasha@njspropertygroup.com' }, query: {} };
    const res = createRes();
    const next = vi.fn();

    await getMessageContacts(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.body.data.contacts).toHaveLength(1);
    expect(res.body.data.contacts[0].id).toBe('conv-user-50');
    expect(res.body.data.contacts[0].name).toBe('NJS Operations & Dispatch Desk');
    expect(res.body.data.hasMore).toBe(false);
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it('FLOW 3 (ADMIN) paginates non-messaged users via SQL take/skip and puts messaged users first', async () => {
    const req = { user: { id: 1, role: 'ADMIN', email: 'admin@njspropertygroup.com' }, query: { page: '1', limit: '10' } };
    const res = createRes();
    const next = vi.fn();

    await getMessageContacts(req, res, next);

    expect(next).not.toHaveBeenCalled();
    const data = res.body.data;
    expect(data.contacts).toHaveLength(10);
    // Active messaged users come first, newest activity at index 0
    expect(data.contacts[0].id).toBe('conv-user-10');
    expect(data.contacts[0].unreadCount).toBe(2);
    expect(data.contacts[1].id).toBe('conv-user-50');
    expect(data.totalAll).toBe(120);
    expect(data.total).toBe(120);
    expect(data.totalNeedsReply).toBe(1);
    expect(data.unreadMsgCount).toBe(2);
    expect(data.page).toBe(1);
    expect(data.limit).toBe(10);
    expect(data.hasMore).toBe(true);

    // Ensure SQL call only asked for the 8 remaining slots on page 1
    const nonMessagedCall = prismaMock.user.findMany.mock.calls[1][0];
    expect(nonMessagedCall.skip).toBe(0);
    expect(nonMessagedCall.take).toBe(8);
  });

  it('FLOW 3 (ADMIN) clamps limit to 100 and returns remaining contacts on page 2', async () => {
    const req = { user: { id: 1, role: 'ADMIN', email: 'admin@njspropertygroup.com' }, query: { page: '2', limit: '500' } };
    const res = createRes();
    const next = vi.fn();

    await getMessageContacts(req, res, next);

    expect(next).not.toHaveBeenCalled();
    const data = res.body.data;
    expect(data.limit).toBe(100);
    expect(data.contacts).toHaveLength(20);
    expect(data.hasMore).toBe(false);
  });

  it('FLOW 3 (ADMIN) summaryOnly=true returns unreadMsgCount without full user scans', async () => {
    const req = { user: { id: 1, role: 'ADMIN', email: 'admin@njspropertygroup.com' }, query: { summaryOnly: 'true' } };
    const res = createRes();
    const next = vi.fn();

    await getMessageContacts(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.body.data.contacts).toEqual([]);
    expect(res.body.data.unreadMsgCount).toBe(2);
    expect(res.body.data.totalNeedsReply).toBe(1);
    expect(prismaMock.user.count).not.toHaveBeenCalled();
  });

  it('FLOW 3 (ADMIN) filter=needs_reply returns only unread contacts', async () => {
    const req = { user: { id: 1, role: 'ADMIN', email: 'admin@njspropertygroup.com' }, query: { filter: 'needs_reply', limit: '40' } };
    const res = createRes();
    const next = vi.fn();

    await getMessageContacts(req, res, next);

    expect(next).not.toHaveBeenCalled();
    const data = res.body.data;
    expect(data.contacts).toHaveLength(1);
    expect(data.contacts[0].id).toBe('conv-user-10');
    expect(data.totalAll).toBe(120);
    expect(data.totalNeedsReply).toBe(1);
    expect(data.hasMore).toBe(false);
  });

  it('FLOW 3 (ADMIN) search matches both message snippets and user names/emails while keeping totalAll', async () => {
    const req = { user: { id: 1, role: 'ADMIN', email: 'admin@njspropertygroup.com' }, query: { search: 'Natasha', limit: '40' } };
    const res = createRes();
    const next = vi.fn();

    await getMessageContacts(req, res, next);

    expect(next).not.toHaveBeenCalled();
    const data = res.body.data;
    expect(data.contacts.some((c) => c.name === 'Natasha Shergill')).toBe(true);
    expect(data.totalAll).toBe(120);
  });

  it('FLOW 3 (ADMIN) returns pinnedContact when deep-linking conversationId outside page 1', async () => {
    // user id 2 has oldest createdAt among non-messaged users, so not in page 1 (limit=10)
    const req = {
      user: { id: 1, role: 'ADMIN', email: 'admin@njspropertygroup.com' },
      query: { page: '1', limit: '10', conversationId: 'conv-user-2' },
    };
    const res = createRes();
    const next = vi.fn();

    await getMessageContacts(req, res, next);

    expect(next).not.toHaveBeenCalled();
    const data = res.body.data;
    expect(data.contacts.some((c) => c.userId === 2)).toBe(false);
    expect(data.pinnedContact).toBeTruthy();
    expect(data.pinnedContact.id).toBe('conv-user-2');
    expect(data.pinnedContact.name).toBe('Client User 2');
  });
});
