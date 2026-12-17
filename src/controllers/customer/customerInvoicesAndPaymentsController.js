import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/ApiError.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { notifyAdmins } from '../../services/adminNotificationService.js';
import { CUSTOMER_JOB_SELECT, toCustomerInvoiceDTO } from '../../utils/dto.js';
import {
  generateUniquePaymentReference,
  getBankDetails,
} from '../../utils/bankDetails.js';

/**
 * Customer Menu 8: Invoices & Payments (/customer/invoices-and-payments)
 * Bank Transfer (BACS) Only — No Stripe/Card Payments.
 */
export const getCustomerInvoices = async (req, res, next) => {
  try {
    const userId = req.user.id;

    const [invoices, bankDetails] = await Promise.all([
      prisma.invoice.findMany({
        where: {
          job: { clientId: userId },
        },
        include: {
          job: {
            select: {
              ...CUSTOMER_JOB_SELECT,
              lead: {
                select: {
                  clientType: true,
                  clientCompanyName: true,
                  clientCompanyAddress: true,
                  clientHomeAddress: true,
                  clientHomePostcode: true,
                  postcode: true,
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      getBankDetails(),
    ]);

    const mappedInvoices = [];
    for (const inv of invoices) {
      let ref = inv.bacsReference;
      if (!ref) {
        ref = generateUniquePaymentReference(inv.job?.reference || inv.invoiceNumber);
        await prisma.invoice.update({
          where: { id: inv.id },
          data: { bacsReference: ref },
        }).catch(() => {});
      }
      const isJobPaid = ['PAID', 'BOOKED', 'INSPECTED', 'DRAFTING', 'QA_REVIEW', 'COMPLETE'].includes(inv.job?.stage);
      const dto = toCustomerInvoiceDTO({ ...inv, bacsReference: ref });
      mappedInvoices.push({
        ...dto,
        status: isJobPaid ? 'PAID' : dto.status,
        paymentReference: ref,
        bankDetails,
      });
    }

    return ApiResponse.success(res, {
      invoices: mappedInvoices,
      total: mappedInvoices.length,
      bankDetails,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Customer "I have made a bank transfer" claim endpoint.
 * Sets InvoiceStatus = CLAIMED, records a Payment row (status: CLAIMED),
 * optionally links a PAYMENT_PROOF Document, and notifies Admin.
 * NEVER marks an invoice or job as PAID.
 */
export const payInvoiceWithCard = async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      paymentMethod,
      bacsReference,
      proofDocumentId,
      clientName: bodyClientName,
    } = req.body || {};
    const invoiceId = parseInt(id, 10);
    const userId = req.user?.id;
    const isAdmin = req.user?.role === 'ADMIN' || req.user?.role === 'SUPER_ADMIN';

    if (isNaN(invoiceId) || invoiceId <= 0) {
      throw ApiError.badRequest('Invalid invoice ID.');
    }

    const methodUpper = String(paymentMethod || 'BACS').toUpperCase().trim();
    if (methodUpper === 'CARD' || methodUpper === 'STRIPE' || methodUpper === 'STRIPE_CARD') {
      throw ApiError.badRequest('Online card payments are disabled. Please pay via Bank Transfer (BACS) only.');
    }

    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        job: {
          include: { terms: true },
        },
      },
    });

    if (!invoice) {
      throw ApiError.notFound('Invoice not found.');
    }

    const isOwner = Boolean(invoice.job?.clientId && invoice.job.clientId === userId);
    if (!isOwner && !isAdmin) {
      throw ApiError.forbidden('You do not have permission to pay or modify this invoice.');
    }

    const termsSigned = Boolean(invoice.job?.terms?.some((t) => t.signed));
    if (!termsSigned) {
      throw ApiError.badRequest('Terms of Engagement must be digitally signed before submitting a bank transfer.');
    }

    if (invoice.status === 'PAID') {
      throw ApiError.badRequest('Invoice has already been settled and paid.');
    }

    if (!['PENDING', 'CLAIMED'].includes(invoice.status)) {
      throw ApiError.badRequest(`Invoice cannot be claimed because its current status is ${invoice.status}.`);
    }

    let validProofDocId = null;
    if (proofDocumentId !== undefined && proofDocumentId !== null && proofDocumentId !== '') {
      const parsedProofId = parseInt(proofDocumentId, 10);
      if (Number.isNaN(parsedProofId)) {
        throw ApiError.badRequest('Invalid proofDocumentId');
      }
      const proofDoc = await prisma.document.findFirst({
        where: {
          id: parsedProofId,
          jobId: invoice.jobId,
          type: 'PAYMENT_PROOF',
        },
      });
      if (!proofDoc) {
        throw ApiError.badRequest('Payment proof document not found for this job.');
      }
      validProofDocId = proofDoc.id;
    }

    const clientDisplayName =
      bodyClientName || req.user?.name || invoice.clientName || invoice.job?.clientName || 'Valued Client';
    const ref =
      bacsReference ||
      invoice.bacsReference ||
      generateUniquePaymentReference(invoice.job?.reference || invoice.invoiceNumber);

    const updatedInvoice = await prisma.invoice.update({
      where: { id: invoice.id },
      data: {
        status: 'CLAIMED',
        paymentMethod: 'BACS_TRANSFER_CLAIMED',
        bacsReference: ref,
      },
      include: { job: true },
    });

    const paymentRecord = await prisma.payment.create({
      data: {
        invoiceId: invoice.id,
        amount: invoice.total,
        date: new Date(),
        reference: ref,
        method: 'BACS_TRANSFER',
        recordedById: userId || null,
        proofDocumentId: validProofDocId,
        status: 'CLAIMED',
        notes: 'Customer submitted "I have made a bank transfer" claim.',
      },
    });

    await prisma.auditLog.create({
      data: {
        jobId: invoice.jobId,
        userId: userId || null,
        action: 'BACS_PAYMENT_CLAIMED',
        details: `Customer ${clientDisplayName} claimed bank transfer of £${Number(invoice.total).toFixed(2)} (Ref: ${ref}). Status set to CLAIMED.`,
      },
    }).catch(() => {});

    await notifyAdmins('PAYMENT', {
      customerName: clientDisplayName,
      jobReference: invoice.job?.reference || invoice.invoiceNumber,
      amount: `£${Number(invoice.total).toFixed(2)}`,
      title: `Verify Bank Transfer - ${invoice.invoiceNumber}`,
      summary: `Customer ${clientDisplayName} submitted a bank transfer claim of £${Number(invoice.total).toFixed(2)} for ${invoice.invoiceNumber} (Ref: ${ref}). Please verify funds in Finance.`,
      link: '/admin/finance/invoices',
    }).catch((err) => console.error('[Notification admin error]:', err.message));

    if (userId) {
      await prisma.notification.create({
        data: {
          userId,
          role: 'CUSTOMER',
          title: `Bank Transfer Claim Logged - £${Number(invoice.total).toFixed(2)}`,
          desc: `Your transfer reference ${ref} for invoice ${invoice.invoiceNumber} has been logged. Our accounts team will verify funds and issue your receipt shortly.`,
          type: 'PAYMENT',
          amount: `£${Number(invoice.total).toFixed(2)}`,
          link: '/customer/invoices-and-payments',
        },
      }).catch((err) => console.error('[Notification customer error]:', err.message));
    }

    return ApiResponse.success(
      res,
      {
        invoice: toCustomerInvoiceDTO(updatedInvoice),
        payment: paymentRecord,
        awaitingAdminVerification: true,
      },
      'Bank transfer claim submitted. Accounts team will verify receipt of funds shortly.'
    );
  } catch (error) {
    next(error);
  }
};
