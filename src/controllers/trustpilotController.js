import { prisma } from '../config/db.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import {
  getTrustpilotConfig,
  runReviewInvitationScan,
  DEFAULT_TRUSTPILOT_URL,
} from '../services/trustpilotService.js';

export const getPublicTrustpilotConfig = async (req, res, next) => {
  try {
    const config = await getTrustpilotConfig();
    return ApiResponse.success(res, config);
  } catch (error) {
    next(error);
  }
};

export const getPublicWhatsAppConfig = async (req, res, next) => {
  try {
    const setting = await prisma.systemSetting.findUnique({
      where: { key: 'whatsapp_number' },
      select: { value: true },
    });
    const digits = String(setting?.value || '').replace(/\D/g, '');
    if (!digits) {
      return ApiResponse.success(res, { enabled: false, url: null });
    }
    return ApiResponse.success(res, { enabled: true, url: `https://wa.me/${digits}` });
  } catch (error) {
    next(error);
  }
};

export const handleReviewRedirect = async (req, res, next) => {
  try {
    const token = String(req.params.token || '').trim();
    const config = await getTrustpilotConfig();
    const targetUrl = config.url || DEFAULT_TRUSTPILOT_URL;

    if (token) {
      const invitation = await prisma.reviewInvitation.findUnique({ where: { token } });
      if (invitation) {
        await prisma.reviewInvitation.update({
          where: { id: invitation.id },
          data: {
            clickedAt: invitation.clickedAt || new Date(),
            status: 'CLICKED',
          },
        });
      }
    }

    return res.redirect(302, targetUrl);
  } catch (error) {
    next(error);
  }
};

export const listReviewInvitations = async (req, res, next) => {
  try {
    const invitations = await prisma.reviewInvitation.findMany({
      include: {
        job: { select: { id: true, reference: true, propertyAddress: true, clientName: true } },
        customer: { select: { id: true, name: true, email: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return ApiResponse.success(res, { invitations, total: invitations.length });
  } catch (error) {
    next(error);
  }
};

export const triggerReviewInvitationScan = async (req, res, next) => {
  try {
    const forceNow = Boolean(req.body?.forceNow);
    const result = await runReviewInvitationScan({ forceNow });
    return ApiResponse.success(res, result, 'Review invitation scan completed');
  } catch (error) {
    next(error);
  }
};
