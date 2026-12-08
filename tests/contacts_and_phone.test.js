import { describe, it, expect, vi, beforeEach } from 'vitest';

const prismaMock = {
  contact: {
    findFirst: vi.fn(async () => null),
    findUnique: vi.fn(async () => null),
    findMany: vi.fn(async () => []),
    create: vi.fn(async ({ data }) => ({ id: 500, ...data })),
    update: vi.fn(async ({ where, data }) => ({ id: where.id, ...data })),
    deleteMany: vi.fn(async () => ({ count: 1 })),
  },
  lead: {
    findMany: vi.fn(async () => []),
    count: vi.fn(async () => 0),
    groupBy: vi.fn(async () => []),
    aggregate: vi.fn(async () => ({ _sum: { estimatedValue: 0 } })),
  },
  job: {
    updateMany: vi.fn(async () => ({ count: 0 })),
  },
  auditLog: {
    create: vi.fn(async () => ({ id: 1 })),
  },
  $transaction: vi.fn(async (cb) => cb(prismaMock)),
};

vi.mock('../src/config/db.js', () => ({ prisma: prismaMock }));

const { ensureContactRecord } = await import('../src/services/customerUserService.js');
const { createContact, mergeContacts } = await import('../src/controllers/crmEntitiesController.js');
const { getCrmAndLeads } = await import('../src/controllers/crmAndLeadsController.js');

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

describe('Contacts & Telephone Numbers fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('ensureContactRecord creates a Contact with normalized UK phone for incoming leads', async () => {
    const res = await ensureContactRecord({
      email: 'Dominic@Example.COM',
      name: 'Dominic Thackray',
      phone: '+447700900123',
    });

    expect(prismaMock.contact.create).toHaveBeenCalledTimes(1);
    const created = prismaMock.contact.create.mock.calls[0][0].data;
    expect(created.email).toBe('dominic@example.com');
    expect(created.phone).toBe('07700 900123');
    expect(created.name).toBe('Dominic Thackray');
    expect(res.id).toBe(500);
  });

  it('createContact normalizes UK phone and rejects duplicate email', async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce({ id: 99 });
    const req = { body: { name: 'Dup User', email: 'dup@example.invalid', phone: '+447700900555' } };
    const res = createRes();
    const next = vi.fn();

    await createContact(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0].statusCode).toBe(409);

    prismaMock.contact.findFirst.mockResolvedValueOnce(null);
    const next2 = vi.fn();
    await createContact({ body: { name: 'New User', email: 'new@example.invalid', phone: '+447700900555' } }, res, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(prismaMock.contact.create.mock.calls[0][0].data.phone).toBe('07700 900555');
  });

  it('mergeContacts preserves phone, email, companyId, and notes from duplicates onto keeper', async () => {
    prismaMock.contact.findUnique.mockResolvedValueOnce({
      id: 10,
      name: 'Keeper',
      phone: null,
      email: null,
      companyId: null,
      notes: null,
    });
    prismaMock.contact.findMany.mockResolvedValueOnce([
      {
        id: 11,
        name: 'Duplicate',
        phone: '+447700900777',
        email: 'keeper@example.invalid',
        companyId: 5,
        notes: 'VIP client',
      },
    ]);

    const req = { user: { id: 1, email: 'admin@njs.invalid' }, body: { keeperId: 10, duplicateIds: [11] } };
    const res = createRes();
    const next = vi.fn();

    await mergeContacts(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(prismaMock.contact.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: {
        phone: '07700 900777',
        email: 'keeper@example.invalid',
        companyId: 5,
        notes: 'VIP client',
      },
    });
    expect(prismaMock.contact.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [11] } } });
  });

  it('getCrmAndLeads searches clientPhone with UK variants when query contains digits', async () => {
    const req = { query: { search: '+447700900123', page: '1', limit: '25' } };
    const res = createRes();
    const next = vi.fn();

    await getCrmAndLeads(req, res, next);

    expect(next).not.toHaveBeenCalled();
    const call = prismaMock.lead.findMany.mock.calls[0][0];
    const phoneTerms = call.where.AND[0].OR.filter((c) => c.clientPhone).map((c) => c.clientPhone.contains);
    expect(phoneTerms).toContain('07700 900123');
    expect(phoneTerms).toContain('07700900123');
  });
});
