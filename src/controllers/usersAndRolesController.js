import bcrypt from 'bcryptjs';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { buildSurveyorProfileData } from './surveyorsController.js';

/**
 * Superadmin Menu 2: Users & Roles
 */
export const getUsersAndRoles = async (req, res, next) => {
  try {
    const { role, status, search, page, limit } = req.query;
    const baseWhere = {
      email: { not: { startsWith: 'deleted_' } },
    };

    if (status && status.toUpperCase() !== 'ALL') {
      baseWhere.status = status.toUpperCase();
    } else if (!status) {
      baseWhere.status = { not: 'INACTIVE' };
    }

    const where = { ...baseWhere };
    if (role) where.role = role.toUpperCase();
    if (search) {
      where.OR = [
        { name: { contains: search } },
        { email: { contains: search } },
        { phone: { contains: search } },
      ];
    }

    const selectFields = {
      id: true,
      name: true,
      email: true,
      role: true,
      phone: true,
      avatar: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      surveyorProfile: true,
      _count: {
        select: {
          assignedJobs: true,
          clientJobs: true,
        },
      },
    };

    const hasPagination = page !== undefined || limit !== undefined;
    if (hasPagination) {
      const parsedPage = Math.max(1, parseInt(page, 10) || 1);
      const parsedLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
      const skip = (parsedPage - 1) * parsedLimit;

      const [users, filteredCount, roleGroups] = await Promise.all([
        prisma.user.findMany({
          where,
          select: selectFields,
          orderBy: { createdAt: 'desc' },
          skip,
          take: parsedLimit,
        }),
        role || search ? prisma.user.count({ where }) : Promise.resolve(null),
        prisma.user.groupBy({
          by: ['role'],
          where: baseWhere,
          _count: { _all: true },
        }),
      ]);

      const countByRole = roleGroups.reduce((acc, g) => {
        acc[g.role] = g._count._all;
        return acc;
      }, {});
      const adminCount = countByRole.ADMIN || 0;
      const surveyorCount = countByRole.SURVEYOR || 0;
      const customerCount = countByRole.CUSTOMER || 0;
      const allCount = roleGroups.reduce((sum, g) => sum + g._count._all, 0);
      const total = filteredCount !== null ? filteredCount : allCount;

      return ApiResponse.success(res, {
        users,
        total,
        page: parsedPage,
        limit: parsedLimit,
        totalPages: Math.max(1, Math.ceil(total / parsedLimit)),
        counts: {
          all: allCount,
          super_admin: adminCount,
          surveyor: surveyorCount,
          customer: customerCount,
        },
      });
    }

    const users = await prisma.user.findMany({
      where,
      select: selectFields,
      orderBy: { createdAt: 'desc' },
    });

    return ApiResponse.success(res, { users, total: users.length });
  } catch (error) {
    next(error);
  }
};

export const getUsersMetrics = async (req, res, next) => {
  try {
    const [totalUsers, adminCount, surveyorCount, customerCount] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { role: 'ADMIN' } }),
      prisma.user.count({ where: { role: 'SURVEYOR' } }),
      prisma.user.count({ where: { role: 'CUSTOMER' } }),
    ]);

    return ApiResponse.success(res, {
      totalUsers,
      adminCount,
      surveyorCount,
      customerCount,
    });
  } catch (error) {
    next(error);
  }
};

export const createUser = async (req, res, next) => {
  try {
    const { name, email, password, role = 'CUSTOMER', phone, accreditation, postcodesCovered } = req.body;

    const cleanName = String(name || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPassword = String(password || '').trim();

    if (!cleanName || !cleanEmail || !cleanPassword) {
      throw ApiError.badRequest('Name, email and password are required');
    }

    if (cleanPassword.length < 6) {
      throw ApiError.badRequest('Password must be at least 6 characters long');
    }

    const rawRole = String(role).toUpperCase();
    const normalizedRole = ['ADMIN', 'SUPER_ADMIN'].includes(rawRole)
      ? 'ADMIN'
      : (rawRole === 'SURVEYOR' ? 'SURVEYOR' : 'CUSTOMER');

    if (normalizedRole === 'SURVEYOR' && (!String(accreditation || '').trim() || !String(postcodesCovered || '').trim())) {
      throw ApiError.badRequest('Surveyor qualification and coverage postcode sectors are required');
    }

    const existing = await prisma.user.findUnique({
      where: { email_role: { email: cleanEmail, role: normalizedRole } },
    });
    if (existing) {
      throw ApiError.badRequest(`A ${normalizedRole.toLowerCase()} account with this email address already exists`);
    }

    const surveyorProfileData = normalizedRole === 'SURVEYOR'
      ? buildSurveyorProfileData({
          ...req.body,
          accreditation: String(accreditation).trim(),
          postcodesCovered: String(postcodesCovered || 'W, SW, WC').trim(),
          maxLoad: req.body.maxLoad ?? 8,
          piiValidated: true,
        })
      : null;

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(cleanPassword, salt);

    const user = await prisma.user.create({
      data: {
        name: cleanName,
        email: cleanEmail,
        password: hashedPassword,
        role: normalizedRole,
        phone: phone ? String(phone).trim() : null,
        status: 'ACTIVE',
        ...(normalizedRole === 'ADMIN' || normalizedRole === 'SURVEYOR'
          ? {
            twoFactorEnabled: true,
            twoFactorMethod: 'EMAIL',
            require2faSetup: false,
          }
          : {}),
        ...(normalizedRole === 'SURVEYOR'
          ? {
            surveyorProfile: {
              create: {
                activeLoad: 0,
                maxLoad: 8,
                ...surveyorProfileData,
              },
            },
          }
          : {}),
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        phone: true,
        status: true,
        createdAt: true,
        surveyorProfile: true,
      },
    });

    return ApiResponse.created(res, { user }, 'User created successfully');
  } catch (error) {
    next(error);
  }
};

export const updateUser = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, email, phone, role, status, password, accreditation, postcodesCovered } = req.body;
    const userId = parseInt(id, 10);

    const existingUser = await prisma.user.findUnique({
      where: { id: userId },
      include: { surveyorProfile: true },
    });
    if (!existingUser) {
      throw ApiError.notFound(`User not found: ${id}`);
    }

    const data = {};
    if (name !== undefined && String(name).trim()) data.name = String(name).trim();
    if (phone !== undefined) data.phone = phone ? String(phone).trim() : null;

    let targetRole = existingUser.role;
    if (role) {
      const upperRole = String(role).toUpperCase().trim();
      targetRole = ['ADMIN', 'SUPER_ADMIN'].includes(upperRole)
        ? 'ADMIN'
        : (upperRole === 'SURVEYOR' ? 'SURVEYOR' : 'CUSTOMER');
      data.role = targetRole;
    }

    let targetEmail = existingUser.email;
    if (email !== undefined) {
      const cleanEmail = String(email).trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        throw ApiError.badRequest('Please provide a valid email address');
      }
      targetEmail = cleanEmail;
      data.email = cleanEmail;
    }

    if (targetEmail !== existingUser.email || targetRole !== existingUser.role) {
      const conflict = await prisma.user.findUnique({
        where: { email_role: { email: targetEmail, role: targetRole } },
        select: { id: true },
      });
      if (conflict && conflict.id !== existingUser.id) {
        throw ApiError.badRequest(`A ${targetRole.toLowerCase()} account with this email address already exists`);
      }
    }

    if (status) {
      const upper = status.toUpperCase();
      if (upper.includes('BLOCK') || upper.includes('INACTIVE') || upper.includes('DEACTIVAT')) {
        data.status = 'INACTIVE';
      } else if (upper.includes('PENDING')) {
        data.status = 'PENDING';
      } else {
        data.status = 'ACTIVE';
      }
    }
    if (password && String(password).trim().length >= 6) {
      const salt = await bcrypt.genSalt(10);
      data.password = await bcrypt.hash(String(password).trim(), salt);
    }

    if ((targetRole === 'ADMIN' || targetRole === 'SURVEYOR') && !existingUser.twoFactorEnabled) {
      data.twoFactorEnabled = true;
      data.twoFactorMethod = 'EMAIL';
      data.require2faSetup = false;
    }

    const user = await prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: userId },
        data,
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          phone: true,
          status: true,
          updatedAt: true,
        },
      });

      if (targetRole === 'SURVEYOR') {
        const surveyorPatch = buildSurveyorProfileData(req.body);
        if (!existingUser.surveyorProfile) {
          await tx.surveyorProfile.create({
            data: {
              userId: updated.id,
              accreditation: surveyorPatch.accreditation || 'Surveyor',
              postcodesCovered: surveyorPatch.postcodesCovered || 'W, SW, WC',
              activeLoad: 0,
              maxLoad: surveyorPatch.maxLoad || 8,
              piiValidated: true,
              ...(surveyorPatch.piiExpiryDate !== undefined ? { piiExpiryDate: surveyorPatch.piiExpiryDate } : {}),
              ...(surveyorPatch.piiPolicyNumber !== undefined ? { piiPolicyNumber: surveyorPatch.piiPolicyNumber } : {}),
              ...(surveyorPatch.ricsNumber !== undefined ? { ricsNumber: surveyorPatch.ricsNumber } : {}),
              ...(surveyorPatch.available !== undefined ? { available: surveyorPatch.available } : {}),
            },
          });
        } else if (Object.keys(surveyorPatch).length > 0) {
          await tx.surveyorProfile.update({
            where: { userId: updated.id },
            data: surveyorPatch,
          });
        }
      }

      return tx.user.findUnique({
        where: { id: updated.id },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          phone: true,
          status: true,
          updatedAt: true,
          surveyorProfile: true,
        },
      });
    });

    return ApiResponse.success(res, { user }, 'User updated successfully');
  } catch (error) {
    next(error);
  }
};

export const deleteUser = async (req, res, next) => {
  try {
    const { id } = req.params;
    let targetUser = null;

    if (typeof id === 'string' && id.includes('@')) {
      const cleanEmail = id.toLowerCase().trim();
      targetUser = await prisma.user.findFirst({
        where: {
          OR: [
            { email: cleanEmail },
            { name: cleanEmail },
          ],
        },
      });
    } else {
      let userId = parseInt(id, 10);
      if (isNaN(userId)) {
        const digits = String(id).replace(/\D/g, '');
        if (digits) {
          userId = parseInt(digits, 10);
        }
      }
      if (!isNaN(userId) && userId > 0) {
        targetUser = await prisma.user.findUnique({ where: { id: userId } });
      }
      if (!targetUser && typeof id === 'string') {
        const cleanEmail = id.toLowerCase().trim();
        targetUser = await prisma.user.findFirst({
          where: {
            OR: [
              { email: cleanEmail },
              { name: cleanEmail },
            ],
          },
        });
      }
    }

    if (!targetUser) {
      throw ApiError.notFound(`User account not found for deletion: ${id}`);
    }

    // Prevent deleting self or primary admin
    if (targetUser.email === 'njsadmin@gmail.com' || (req.user && req.user.id === targetUser.id)) {
      throw ApiError.badRequest('The primary administrator account cannot be deleted');
    }

    // Cascade cleanups & permanent deletion inside a transaction
    const cleanTargetEmail = targetUser.email ? targetUser.email.toLowerCase().trim() : '';

    await prisma.$transaction(async (tx) => {
      if (targetUser.role === 'CUSTOMER') {
        const userJobs = await tx.job.findMany({
          where: {
            OR: [
              { clientId: targetUser.id },
              ...(cleanTargetEmail ? [{ clientEmail: cleanTargetEmail }] : []),
            ],
          },
          select: { id: true, leadId: true },
        });
        const jobIds = [...new Set(userJobs.map((j) => j.id))];
        const linkedLeadIds = [...new Set(userJobs.map((j) => j.leadId).filter(Boolean))];

        if (jobIds.length) {
          await tx.customerReview.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.supportTicket.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.activityEvent.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.emailLog.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.callLog.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.complaintLog.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.appointment.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.term.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.invoice.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.quote.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.message.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.auditLog.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.document.deleteMany({ where: { jobId: { in: jobIds } } });
          await tx.conversation.updateMany({ where: { jobId: { in: jobIds } }, data: { jobId: null } });
          await tx.job.deleteMany({ where: { id: { in: jobIds } } });
        }

        const leadsToDelete = await tx.lead.findMany({
          where: {
            OR: [
              ...(linkedLeadIds.length ? [{ id: { in: linkedLeadIds } }] : []),
              ...(cleanTargetEmail ? [{ clientEmail: cleanTargetEmail }] : []),
            ],
          },
          select: { id: true },
        });
        const leadIds = [...new Set(leadsToDelete.map((l) => l.id))];
        if (leadIds.length) {
          await tx.job.updateMany({ where: { leadId: { in: leadIds } }, data: { leadId: null } });
          await tx.activityEvent.deleteMany({ where: { leadId: { in: leadIds } } });
          await tx.emailLog.deleteMany({ where: { leadId: { in: leadIds } } });
          await tx.callLog.deleteMany({ where: { leadId: { in: leadIds } } });
          await tx.complaintLog.deleteMany({ where: { leadId: { in: leadIds } } });
          await tx.quote.deleteMany({ where: { leadId: { in: leadIds } } });
          await tx.lead.deleteMany({ where: { id: { in: leadIds } } });
        }

        if (cleanTargetEmail) {
          await tx.contact.deleteMany({ where: { email: cleanTargetEmail } });
        }
      } else {
        await tx.surveyorProfile.deleteMany({ where: { userId: targetUser.id } });
        await tx.job.updateMany({ where: { surveyorId: targetUser.id }, data: { surveyorId: null } });
        await tx.job.updateMany({ where: { clientId: targetUser.id }, data: { clientId: null } });
        await tx.conversation.updateMany({ where: { assignedToId: targetUser.id }, data: { assignedToId: null } });
      }

      await tx.notification.deleteMany({ where: { userId: targetUser.id } });
      await tx.customerReview.deleteMany({ where: { userId: targetUser.id } });
      await tx.supportTicket.deleteMany({ where: { userId: targetUser.id } });
      await tx.auditLog.deleteMany({ where: { userId: targetUser.id } });
      await tx.message.deleteMany({ where: { senderId: targetUser.id } });
      await tx.conversation.deleteMany({ where: { customerId: targetUser.id } });
      await tx.passwordResetToken.deleteMany({ where: { userId: targetUser.id } });
      await tx.userPreference.deleteMany({ where: { userId: targetUser.id } });

      await tx.user.delete({ where: { id: targetUser.id } });
    });

    return ApiResponse.success(res, null, 'User account removed successfully');
  } catch (error) {
    next(error);
  }
};

export const getRolePermissions = async (req, res, next) => {
  try {
    const setting = await prisma.systemSetting.findUnique({
      where: { key: 'role_menu_permissions' },
    });

    let permissions = null;
    if (setting?.value) {
      try {
        permissions = JSON.parse(setting.value);
      } catch {
        permissions = null;
      }
    }

    return ApiResponse.success(res, { permissions });
  } catch (error) {
    next(error);
  }
};

export const updateRolePermissions = async (req, res, next) => {
  try {
    const { permissions } = req.body;
    if (!permissions || typeof permissions !== 'object') {
      throw ApiError.badRequest('Valid permissions object is required');
    }

    const value = JSON.stringify(permissions);

    const setting = await prisma.systemSetting.upsert({
      where: { key: 'role_menu_permissions' },
      update: { value, category: 'GENERAL' },
      create: { key: 'role_menu_permissions', value, category: 'GENERAL' },
    });

    return ApiResponse.success(res, { permissions: JSON.parse(setting.value) }, 'Role permissions updated successfully');
  } catch (error) {
    next(error);
  }
};


