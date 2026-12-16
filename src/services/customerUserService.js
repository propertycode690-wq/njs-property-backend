import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/db.js';
import { env } from '../config/env.js';
import { normalizeUkPhoneForStorage } from '../utils/phoneNormalizer.js';

/**
 * Ensures a CUSTOMER user exists in the database `users` table.
 * If not, creates them with status PENDING and a random unusable password hash.
 * Links all matching leads and jobs to this user's clientId.
 */
export const ensureCustomerUser = async ({ email, name, phone }) => {
  const cleanEmail = (email || '').toLowerCase().trim();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return null;
  }

  let user = await prisma.user.findUnique({
    where: { email_role: { email: cleanEmail, role: 'CUSTOMER' } },
  });

  if (!user) {
    // Generate random unguessable unusable password hash
    const randomSecret = crypto.randomBytes(32).toString('hex');
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(randomSecret, salt);

    const normalizedPhone = phone ? normalizeUkPhoneForStorage(phone) || String(phone).trim() : null;

    user = await prisma.user.create({
      data: {
        email: cleanEmail,
        name: (name || 'Valued Client').trim(),
        phone: normalizedPhone,
        password: hashedPassword,
        role: 'CUSTOMER',
        status: 'PENDING',
      },
    });
  } else if (user.role === 'CUSTOMER') {
    const updates = {};
    if ((!user.name || user.name === 'Valued Client') && name) {
      updates.name = name.trim();
    }
    if (!user.phone && phone) {
      updates.phone = normalizeUkPhoneForStorage(phone) || String(phone).trim();
    }
    if (Object.keys(updates).length > 0) {
      user = await prisma.user.update({
        where: { id: user.id },
        data: updates,
      });
    }
  }

  // Connect jobs to this customer's user.id ONLY after email verification (status === ACTIVE)
  if (user && user.status === 'ACTIVE') {
    try {
      await prisma.job.updateMany({
        where: { clientEmail: cleanEmail, clientId: null },
        data: {
          clientId: user.id,
        },
      });
    } catch (syncErr) {
      console.error('[ensureCustomerUser job sync error]:', syncErr.message);
    }
  }

  return user;
};

/**
 * Generates a signed, expiring JWT token strictly for portal activation (valid for 7 days).
 */
export const generateActivationToken = (user) => {
  if (!user || !user.id || !user.email) {
    throw new Error('Valid user record required to generate activation token.');
  }

  return jwt.sign(
    {
      id: user.id,
      email: user.email.toLowerCase().trim(),
      tokenVersion: typeof user.tokenVersion === 'number' ? user.tokenVersion : 0,
      purpose: 'portal_activation',
    },
    env.JWT_SECRET,
    { expiresIn: '7d' }
  );
};

/**
 * Ensures a CRM Contact record exists for incoming leads/enquiries.
 * Deduplicates by normalized email (preferred) or normalized UK phone, and fills missing fields without overwriting existing ones.
 */
export const ensureContactRecord = async ({ email, name, phone, type = 'CLIENT' } = {}) => {
  const cleanEmail = email && String(email).includes('@') ? String(email).toLowerCase().trim() : null;
  const cleanPhone = phone ? normalizeUkPhoneForStorage(phone) || String(phone).trim() : null;
  const rawName = String(name || '').trim();
  const cleanName = rawName && rawName.toLowerCase() !== 'client' ? rawName : cleanEmail ? cleanEmail.split('@')[0] : 'Client';

  if (!cleanEmail && !cleanPhone && (!rawName || rawName.toLowerCase() === 'client')) {
    return null;
  }

  let existing = null;
  if (cleanEmail) {
    existing = await prisma.contact.findFirst({ where: { email: cleanEmail } });
  }
  if (!existing && cleanPhone) {
    existing = await prisma.contact.findFirst({ where: { phone: cleanPhone } });
  }

  if (existing) {
    const updates = {};
    if (!existing.phone && cleanPhone) updates.phone = cleanPhone;
    if (!existing.email && cleanEmail) updates.email = cleanEmail;
    if ((!existing.name || existing.name === 'Client' || existing.name === 'Valued Client') && rawName) {
      updates.name = rawName;
    }
    if (Object.keys(updates).length > 0) {
      return prisma.contact.update({ where: { id: existing.id }, data: updates });
    }
    return existing;
  }

  return prisma.contact.create({
    data: {
      name: cleanName,
      email: cleanEmail,
      phone: cleanPhone,
      type,
    },
  });
};
