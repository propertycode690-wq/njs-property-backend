import fs from 'fs';
import crypto from 'crypto';
import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/ApiError.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { sendTermsSignedEmail } from '../../services/emailService.js';
import { notifyAdmins } from '../../services/adminNotificationService.js';
import { generateTermReference } from '../../utils/references.js';
import { toCustomerTermDTO } from '../../utils/dto.js';
import { transitionJobStage } from '../../utils/jobTransitions.js';
import {
  generateAndStoreSignedTermsPdf,
  renderTermsFromTemplate,
} from '../../services/termsTemplateService.js';
import { buildDocumentDownloadUrl, resolveStoragePath } from '../../utils/fileStorage.js';
import { logActivity, recordTermsView } from '../../services/activityService.js';
import { getCompanyConfig } from '../../config/companyConfig.js';
import {
  stripInternalReviewContent,
  parseContractPackSections,
  getCustomerSafeSections,
  buildCancellationFormPayload,
  REQUIRED_CONFIRMATIONS,
} from '../../services/termsContractPackService.js';

/**
 * Customer Menu 7: Terms to Sign (/customer/terms-to-sign)
 * Digital Signature & Statutory RICS Terms
 */
export const getTermsToSign = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const userEmail = req.user.email;
    const { quoteId, jobId } = req.query || {};

    const termInclude = {
      job: {
        select: {
          id: true,
          reference: true,
          propertyAddress: true,
          clientPhone: true,
          serviceType: true,
          stage: true,
          invoices: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { id: true, invoiceNumber: true, subtotal: true, vatAmount: true, total: true, status: true },
          },
          quotes: {
            where: { status: 'ACCEPTED' },
            orderBy: { acceptedAt: 'desc' },
            take: 1,
            select: { id: true, reference: true, baseFee: true, vatAmount: true, totalAmount: true, status: true },
          },
        },
      },
    };

    const normalizedEmail = (userEmail || '').toLowerCase().trim();
    const ownerOr = [{ clientId: userId }];
    if (normalizedEmail) ownerOr.push({ clientEmail: normalizedEmail });

    const ownerFilter = {
      NOT: { documentTitle: { startsWith: '[SUPERSEDED]' } },
      job: { OR: ownerOr },
    };

    let term = null;

    if (quoteId) {
      const numericQuoteId = parseInt(quoteId, 10);
      const matchedQuote = await prisma.quote.findFirst({
        where: {
          OR: [
            ...(!isNaN(numericQuoteId) ? [{ id: numericQuoteId }] : []),
            { reference: String(quoteId) },
          ],
        },
        select: { jobId: true },
      });
      if (matchedQuote?.jobId) {
        term = await prisma.term.findFirst({
          where: {
            jobId: matchedQuote.jobId,
            ...ownerFilter,
          },
          include: termInclude,
          orderBy: { updatedAt: 'desc' },
        });
      }
    }

    if (!term && jobId) {
      const numericJobId = parseInt(jobId, 10);
      term = await prisma.term.findFirst({
        where: {
          job: {
            OR: [
              ...(!isNaN(numericJobId) ? [{ id: numericJobId }] : []),
              { reference: String(jobId) },
            ],
          },
          ...ownerFilter,
        },
        include: termInclude,
        orderBy: { updatedAt: 'desc' },
      });
    }

    if (!term) {
      term = await prisma.term.findFirst({
        where: ownerFilter,
        include: termInclude,
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      });
    }

    let resultTerm = term;
    if (term) {
      let signedDoc = await prisma.document.findFirst({
        where: { jobId: term.jobId, type: 'SIGNED_TERMS', visibleToCustomer: true },
        select: { id: true, storagePath: true },
        orderBy: { createdAt: 'desc' },
      });

      const docExistsOnDisk = Boolean(
        signedDoc?.storagePath && fs.existsSync(resolveStoragePath(signedDoc.storagePath))
      );
      if (term.signed && (!signedDoc || !docExistsOnDisk)) {
        try {
          const regenerated = await generateAndStoreSignedTermsPdf({
            term,
            job: term.job,
            uploadedById: userId || null,
            customerSupplied: term.customerOrderFieldsJson || {},
          });
          if (regenerated?.document?.id) {
            signedDoc = regenerated.document;
          }
        } catch (regenErr) {
          console.error('[getTermsToSign] Failed to generate missing signed PDF:', regenErr.message);
        }
      }

      const cleanContent = stripInternalReviewContent(term.content || '');
      const parsedSections = getCustomerSafeSections(parseContractPackSections(cleanContent, term.templateId || ''));
      resultTerm = {
        ...term,
        content: cleanContent,
        sections: parsedSections,
        requiredConfirmations: REQUIRED_CONFIRMATIONS,
        // Never assume an advanced job stage means Terms are signed; rely strictly on DB term.signed.
        signed: Boolean(term.signed),
        signedPdfUrl: term.signed && signedDoc ? buildDocumentDownloadUrl(signedDoc.id) : null,
        customerFields: {
          customerPhone: term.job?.clientPhone || '',
          correspondenceAddress: term.job?.propertyAddress || '',
        },
      };
      if (!term.signed) {
        await recordTermsView({ termId: term.id, jobId: term.jobId, actorType: 'CUSTOMER', actorId: userId }).catch(() => {});
      }
    }

    return ApiResponse.success(res, { term: resultTerm });
  } catch (error) {
    next(error);
  }
};

export const executeDigitalSignature = async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      signatureData,
      property,
      surveyType,
      clientName: bodyClientName,
      customerPhone,
      correspondenceAddress,
      secondCustomerName,
      clientConcerns,
      purchasePrice,
      propertyLink,
      vendorAgentDetails,
      agreedToTerms,
      confirmations,
      earlyStartRequested,
      customerOrderFields,
    } = req.body;
    const termId = parseInt(id);
    const userId = req.user?.id;
    const userEmail = (req.user?.email || '').toLowerCase().trim();
    const isAdmin = req.user?.role === 'ADMIN' || req.user?.role === 'SUPER_ADMIN';

    if (agreedToTerms === false) {
      throw ApiError.badRequest('You must agree to the Terms of Engagement before signing.');
    }
    if (confirmations !== undefined) {
      const confirmedValues = Array.isArray(confirmations)
        ? confirmations.filter(Boolean)
        : confirmations && typeof confirmations === 'object'
        ? Object.values(confirmations).filter(Boolean)
        : [];
      if (confirmedValues.length < REQUIRED_CONFIRMATIONS.length) {
        throw ApiError.badRequest('All three client contract confirmations must be ticked before signing.');
      }
    }

    let term = null;
    if (!isNaN(termId) && termId > 0) {
      term = await prisma.term.findUnique({
        where: { id: termId },
        include: { job: true },
      });
    } else {
      term = await prisma.term.findFirst({
        where: { reference: String(id) },
        include: { job: true },
      });
    }

    if (!term) {
      throw ApiError.notFound('Terms agreement not found.');
    }

    const isOwner = Boolean(
      (term.job?.clientId && term.job.clientId === userId) ||
      (userEmail && (
        (term.clientEmail || '').toLowerCase().trim() === userEmail ||
        (term.job?.clientEmail || '').toLowerCase().trim() === userEmail
      ))
    );

    if (!isOwner && !isAdmin) {
      throw ApiError.forbidden('You do not have permission to sign this agreement.');
    }

    const resolvedConcerns = String(
      clientConcerns ??
        customerOrderFields?.clientConcerns ??
        customerOrderFields?.specificConcerns ??
        ''
    ).trim();
    const resolvedSecondCustomerName = String(
      secondCustomerName ?? customerOrderFields?.secondCustomerName ?? ''
    ).trim();
    const resolvedCorrespondenceAddress = String(
      correspondenceAddress ?? customerOrderFields?.correspondenceAddress ?? ''
    ).trim();
    const resolvedPurchasePrice = String(
      purchasePrice ?? customerOrderFields?.purchasePrice ?? ''
    ).trim();
    const resolvedPropertyLink = String(
      propertyLink ?? customerOrderFields?.propertyLink ?? ''
    ).trim();
    const resolvedVendorAgent = String(
      vendorAgentDetails ?? customerOrderFields?.vendorAgentDetails ?? ''
    ).trim();

    const missingClientFields = [
      !resolvedConcerns && 'Specific Property Concerns / Notes for the Surveyor',
      !resolvedSecondCustomerName && 'Second Client Name',
      !resolvedCorrespondenceAddress && 'Correspondence Address',
      !resolvedPurchasePrice && 'Purchase Price',
      !resolvedPropertyLink && 'Rightmove / Zoopla / Property Link',
      !resolvedVendorAgent && 'Vendor / Estate Agent Details',
    ].filter(Boolean);

    if (missingClientFields.length > 0) {
      throw ApiError.badRequest(
        `Please complete all mandatory client details before signing: ${missingClientFields.join(', ')}.`
      );
    }

    const customerSupplied = {
      ...(customerPhone ? { customerPhone: String(customerPhone).trim() } : {}),
      ...(resolvedCorrespondenceAddress ? { correspondenceAddress: resolvedCorrespondenceAddress } : {}),
      ...(resolvedSecondCustomerName ? { secondCustomerName: resolvedSecondCustomerName } : {}),
      ...(resolvedConcerns ? { clientConcerns: resolvedConcerns } : {}),
      ...(resolvedPurchasePrice ? { purchasePrice: resolvedPurchasePrice } : {}),
      ...(resolvedPropertyLink ? { propertyLink: resolvedPropertyLink } : {}),
      ...(resolvedVendorAgent ? { vendorAgentDetails: resolvedVendorAgent } : {}),
    };

    const signedAt = new Date();
    const signerIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '86.142.19.42';
    const signerUserAgent = req.headers['user-agent'] || 'Chrome Browser (Client Portal)';
    let finalContent = stripInternalReviewContent(String(term?.content || ''));
    if (customerSupplied.purchasePrice) {
      const cleanPrice = String(customerSupplied.purchasePrice).replace(/^£/, '').trim();
      finalContent = finalContent.replace(/(Purchase price\s+)£Not disclosed/gi, `$1£${cleanPrice}`);
    }
    if (customerSupplied.propertyLink) {
      finalContent = finalContent.replace(
        /(Rightmove\/\s*zoopla\/\s*property details link\s+)N\/A/gi,
        `$1${customerSupplied.propertyLink}`
      );
    }
    if (customerSupplied.vendorAgentDetails) {
      finalContent = finalContent.replace(
        /To be confirmed with agent\/vendor/gi,
        `Agent: ${customerSupplied.vendorAgentDetails}`
      );
    }
    if (customerSupplied.clientConcerns) {
      finalContent = finalContent
        .replace(/e\.g:\s*cracks to brickwork,\s*damp,\s*roof tiles slipping,\s*etc\.?/gi, '')
        .replace(/Residential property inspection\s*\/\s*valuation/gi, customerSupplied.clientConcerns)
        .replace(/\n{3,}/g, '\n\n');
    }
    if (
      customerSupplied.customerPhone ||
      customerSupplied.correspondenceAddress ||
      customerSupplied.secondCustomerName ||
      customerSupplied.clientConcerns ||
      customerSupplied.purchasePrice ||
      customerSupplied.propertyLink ||
      customerSupplied.vendorAgentDetails
    ) {
      const suppliedLines = [
        '\n--- CUSTOMER-SUPPLIED DETAILS AT SIGNING ---',
        ...(customerSupplied.customerPhone ? [`Customer Phone: ${customerSupplied.customerPhone}`] : []),
        ...(customerSupplied.correspondenceAddress ? [`Correspondence Address: ${customerSupplied.correspondenceAddress}`] : []),
        ...(customerSupplied.secondCustomerName ? [`Additional Client: ${customerSupplied.secondCustomerName}`] : []),
        ...(customerSupplied.purchasePrice ? [`Purchase Price: ${customerSupplied.purchasePrice}`] : []),
        ...(customerSupplied.propertyLink ? [`Property Details / Listing Link: ${customerSupplied.propertyLink}`] : []),
        ...(customerSupplied.vendorAgentDetails ? [`Vendor / Estate Agent Details: ${customerSupplied.vendorAgentDetails}`] : []),
        ...(customerSupplied.clientConcerns ? [`Client Concerns / Specific Areas of Concern: ${customerSupplied.clientConcerns}`] : []),
      ].join('\n');
      finalContent = `${finalContent}${suppliedLines}`;
    }
    const contentDigest = crypto.createHash('sha256').update(finalContent).digest('hex');
    const hashData = `${id}|${userEmail}|${signedAt.toISOString()}|${signerIp}|${signerUserAgent}|${contentDigest}`;
    const tamperAuditHash = crypto.createHash('sha256').update(hashData).digest('hex');

    let updatedTerm = null;
    let activeJobForPdf = term?.job || null;
    if (term) {
      const earlyStartBool = Boolean(earlyStartRequested);
      updatedTerm = await prisma.$transaction(async (tx) => {
        if (
          term.jobId &&
          (customerSupplied.customerPhone ||
            customerSupplied.clientConcerns ||
            customerSupplied.propertyLink ||
            customerSupplied.vendorAgentDetails ||
            customerSupplied.purchasePrice)
        ) {
          const jobPatch = {};
          if (customerSupplied.customerPhone) {
            jobPatch.clientPhone = customerSupplied.customerPhone;
          }
          if (customerSupplied.propertyLink && !term.job?.propertyLink) {
            jobPatch.propertyLink = customerSupplied.propertyLink;
          }
          if (customerSupplied.vendorAgentDetails && !term.job?.estateAgentName) {
            jobPatch.estateAgentName = String(customerSupplied.vendorAgentDetails).slice(0, 191);
          }
          if (customerSupplied.purchasePrice && !term.job?.purchasePrice) {
            const parsedPrice = Number(String(customerSupplied.purchasePrice).replace(/[^0-9.]/g, ''));
            if (Number.isFinite(parsedPrice) && parsedPrice > 0) {
              jobPatch.purchasePrice = parsedPrice;
            }
          }
          if (customerSupplied.clientConcerns) {
            const existingNotes = String(term.job?.specialInstructions || '').trim();
            const concernBlock = `Client Concerns: ${customerSupplied.clientConcerns}`;
            if (!existingNotes) {
              jobPatch.specialInstructions = concernBlock;
            } else if (!existingNotes.includes(customerSupplied.clientConcerns)) {
              jobPatch.specialInstructions = `${existingNotes}\n\n${concernBlock}`;
            }
          }
          if (Object.keys(jobPatch).length > 0) {
            await tx.job.update({
              where: { id: term.jobId },
              data: jobPatch,
            });
          }
        }
        const savedTerm = await tx.term.update({
          where: { id: term.id },
          data: {
            signed: true,
            content: finalContent,
            signatureData: signatureData || req.user?.name || 'Digitally Signed',
            signedAt,
            signerIp,
            signerUserAgent,
            tamperAuditHash,
            confirmationsJson: confirmations || null,
            earlyStartRequested: earlyStartBool,
            earlyStartRequestedAt: earlyStartBool ? signedAt : null,
            earlyStartIp: earlyStartBool ? String(signerIp).slice(0, 64) : null,
            customerOrderFieldsJson: customerOrderFields || customerSupplied || null,
            valuationScheduleSnapshotJson: term.job?.valuationScheduleJson || null,
          },
        });

        // Advance job stage to TERMS_SIGNED atomically in same DB transaction
        if (term.jobId) {
          if (term.job?.stage === 'QUOTE_ISSUED') {
            await transitionJobStage({
              jobId: term.jobId,
              targetStage: 'QUOTE_ACCEPTED',
              userId: userId || null,
              allowSkipIfLower: true,
              reason: 'Auto-confirmed quotation acceptance prior to Terms signature.',
              tx,
            });
          }
          await transitionJobStage({
            jobId: term.jobId,
            targetStage: 'TERMS_SIGNED',
            userId: userId || null,
            allowSkipIfLower: true,
            reason: `RICS Terms of Engagement digitally signed by ${req.user?.name || 'Client'}.`,
            tx,
          });
        }
        return savedTerm;
      });
    } else {
      // Find matching job for user (strictly by clientId) to create/sign a real term
      const matchingJob = await prisma.job.findFirst({
        where: {
          OR: [
            { clientId: userId },
            ...(userEmail ? [{ clientEmail: userEmail }] : []),
          ],
        },
        orderBy: { createdAt: 'desc' },
      });

      if (matchingJob) {
        const resolvedEmail = userEmail || matchingJob.clientEmail;
        if (!resolvedEmail) {
          throw ApiError.badRequest('Client email is required to execute Terms of Engagement.');
        }

        // App-layer uniqueness guard: only create a fresh term if no active (non-superseded) term exists
        const existingActiveTerm = await prisma.term.findFirst({
          where: {
            jobId: matchingJob.id,
            NOT: { documentTitle: { startsWith: '[SUPERSEDED]' } },
          },
        });

        if (existingActiveTerm && !existingActiveTerm.signed) {
          // Reuse and sign the existing unsigned term instead of creating a duplicate
          updatedTerm = await prisma.term.update({
            where: { id: existingActiveTerm.id },
            data: {
              signed: true,
              signatureData: signatureData || req.user?.name || 'Digitally Signed',
              signedAt,
              signerIp,
              signerUserAgent,
              tamperAuditHash,
            },
            include: { job: true },
          });
        } else if (existingActiveTerm && existingActiveTerm.signed) {
          // Already signed — return it without creating a duplicate
          updatedTerm = await prisma.term.findUnique({ where: { id: existingActiveTerm.id }, include: { job: true } });
        } else {
          const rendered = await renderTermsFromTemplate({
            serviceType: surveyType || matchingJob.serviceType,
            job: matchingJob,
          });
          updatedTerm = await prisma.term.create({
            data: {
              reference: await generateTermReference(),
              jobId: matchingJob.id,
              clientName: bodyClientName || req.user?.name || matchingJob.clientName || 'Valued Client',
              clientEmail: resolvedEmail,
              documentTitle: rendered.documentTitle,
              templateId: rendered.templateId,
              templateVersion: rendered.templateVersion,
              content: rendered.renderedContent,
              signed: true,
              signatureData: signatureData || req.user?.name || 'Digitally Signed',
              signedAt,
              signerIp,
              signerUserAgent,
              tamperAuditHash,
            },
            include: { job: true },
          });
        }
        activeJobForPdf = matchingJob;

        // Advance matchingJob stage to TERMS_SIGNED after Term is recorded in DB
        try {
          if (matchingJob.stage === 'QUOTE_ISSUED') {
            await transitionJobStage({
              jobId: matchingJob.id,
              targetStage: 'QUOTE_ACCEPTED',
              userId: userId || null,
              allowSkipIfLower: true,
              reason: 'Auto-confirmed quotation acceptance prior to Terms signature.',
            });
          }
          await transitionJobStage({
            jobId: matchingJob.id,
            targetStage: 'TERMS_SIGNED',
            userId: userId || null,
            allowSkipIfLower: true,
            reason: `RICS Terms of Engagement digitally signed by ${req.user?.name || 'Client'}.`,
          });
        } catch (err) {
          console.error('[Terms matchingJob stage update error]:', err.message);
        }
      } else {
        throw ApiError.notFound('Terms agreement or active instruction not found for this account.');
      }
    }

    // Generate and store signed PDF as Document (type: SIGNED_TERMS, visibleToCustomer: true)
    let signedPdfUrl = null;
    let signedDocumentId = null;
    let signedTermsAttachment = null;
    if (updatedTerm) {
      await logActivity({
        jobId: updatedTerm.jobId,
        type: 'TERMS_SIGNED',
        actorType: 'CUSTOMER',
        actorId: userId || null,
        summary: `Terms ${updatedTerm.reference} signed by ${updatedTerm.clientName} (IP: ${signerIp})`,
        dedupeKey: `terms-signed-${updatedTerm.id}`,
        metadata: {
          termId: updatedTerm.id,
          signedAt: signedAt.toISOString(),
          signerIp: String(signerIp),
        },
      }).catch(() => {});
      try {
        const pdfRes = await generateAndStoreSignedTermsPdf({
          term: updatedTerm,
          job: activeJobForPdf,
          uploadedById: userId || null,
          customerSupplied,
        });
        signedPdfUrl = pdfRes.downloadUrl;
        signedDocumentId = pdfRes.document?.id || null;
        if (pdfRes.document?.storagePath) {
          const fullPdfPath = resolveStoragePath(pdfRes.document.storagePath);
          if (fullPdfPath && fs.existsSync(fullPdfPath)) {
            signedTermsAttachment = {
              filename: pdfRes.document.originalName || `Signed_Terms_${updatedTerm.reference || finalTermId}.pdf`,
              content: fs.readFileSync(fullPdfPath),
            };
          }
        }
      } catch (pdfErr) {
        console.error('[Signed Terms PDF generation error]:', pdfErr.message);
      }
    }

    // Dispatch single Terms Accepted & Signed Confirmation Email (idempotent per jobId + termId)
    let emailSent = false;
    let emailError = null;
    let deduplicated = false;
    try {
      const finalTermId = updatedTerm?.id || term?.id || termId;
      const finalJobId = updatedTerm?.jobId || term?.jobId || activeJobForPdf?.id || null;
      const dedupeKey = finalJobId
        ? `TERMS_SIGNED:job:${finalJobId}:term:${finalTermId}`
        : `TERMS_SIGNED:term:${finalTermId}`;

      const existingEmailLog = await prisma.emailLog.findUnique({ where: { dedupeKey } });
      if (existingEmailLog) {
        deduplicated = true;
      } else {
        const recipientEmail = userEmail || req.user?.email || updatedTerm?.clientEmail || term?.clientEmail || term?.job?.clientEmail;
        const clientDisplayName =
          bodyClientName || req.user?.name || updatedTerm?.clientName || term?.clientName || term?.job?.clientName || 'Valued Client';
        const resolvedJobRef = activeJobForPdf?.reference || term?.job?.reference || `JOB-2026-${finalJobId || finalTermId || 'NJS'}`;
        const resolvedSurveyType = surveyType || activeJobForPdf?.serviceType || term?.job?.serviceType || 'RICS Property Survey';
        const resolvedProperty = property || activeJobForPdf?.propertyAddress || term?.job?.propertyAddress || 'Property Address Not Available';

        let agreedFee = null;
        if (finalJobId) {
          const [acceptedQ, jobInv] = await Promise.all([
            prisma.quote.findFirst({ where: { jobId: finalJobId, status: 'ACCEPTED' }, orderBy: { updatedAt: 'desc' } }),
            prisma.invoice.findFirst({ where: { jobId: finalJobId }, orderBy: { updatedAt: 'desc' } }),
          ]);
          agreedFee = acceptedQ?.totalAmount || jobInv?.total || null;
        }

        if (recipientEmail && recipientEmail.includes('@')) {
          const emailRes = await sendTermsSignedEmail({
            to: recipientEmail,
            clientName: clientDisplayName,
            jobRef: resolvedJobRef,
            surveyType: resolvedSurveyType,
            propertyAddress: resolvedProperty,
            signedAt,
            signerIp,
            tamperAuditHash,
            totalFee: agreedFee,
            signedPdfUrl,
            attachments: signedTermsAttachment ? [signedTermsAttachment] : [],
            jobId: finalJobId,
            dedupeKey,
          });
          emailSent = Boolean(emailRes?.success);
          emailError = emailRes?.error || null;

          if (!emailRes?.emailLogId) {
            await prisma.emailLog
              .create({
                data: {
                  jobId: finalJobId,
                  recipientEmail,
                  recipientRole: 'CUSTOMER',
                  templateKey: 'TERMS_SIGNED',
                  dedupeKey,
                  status: emailSent ? 'SENT' : 'FAILED',
                  provider: emailRes?.provider || 'resend',
                  subject: emailRes?.subject || `Terms accepted and signed: ${resolvedProperty} — NJS Property Group`,
                  htmlBody: emailRes?.html || '<p>Terms accepted and signed</p>',
                  errorMessage: emailError || null,
                },
              })
              .catch((logErr) => {
                if (logErr?.code === 'P2002') deduplicated = true;
              });
          }
        }

        if (!deduplicated) {
          if (userId) {
            prisma.notification
              .create({
                data: {
                  userId,
                  role: 'CUSTOMER',
                  title: '✓ Terms accepted and signed',
                  desc: `Your electronic contract has been confirmed. Next step: settle the invoice to unlock booking.`,
                  type: 'terms',
                  link: '/customer/invoices-and-payments',
                },
              })
              .catch(() => {});
          }

          await notifyAdmins(
            'TERMS_SIGNED',
            {
              customerName: clientDisplayName,
              customerEmail: clientEmail || undefined,
              jobId: term.jobId || null,
              jobReference: resolvedJobRef,
              summary: `Client signed RICS Terms of Engagement for ${resolvedProperty} (Ref: ${resolvedJobRef}).`,
              link: '/admin/terms',
            }
          ).catch(() => {});
        }
      }
    } catch (emailErr) {
      console.error('[sendTermsSignedEmail] error:', emailErr.message);
    }

    const finalTermPayload = updatedTerm
      ? {
          ...updatedTerm,
          content: stripInternalReviewContent(updatedTerm.content || ''),
          signedPdfUrl,
          signedDocumentId,
        }
      : { id: termId, signed: true, signedPdfUrl, signedDocumentId };

    return ApiResponse.success(
      res,
      {
        term: finalTermPayload,
        signedPdfUrl,
        signedDocumentId,
        emailSent,
        emailError,
        deduplicated,
      },
      'Terms of Engagement executed successfully. Your survey appointment is now being booked!'
    );
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/customer/terms-to-sign/:id/cancellation-form
 * Downloadable optional 14-day cancellation form.
 */
export const getCancellationForm = async (req, res, next) => {
  try {
    const termId = parseInt(req.params.id, 10);
    const term = await prisma.term.findUnique({
      where: { id: termId },
      include: { job: true },
    });
    if (!term) throw ApiError.notFound('Terms agreement not found.');
    const isOwner = Boolean(term.job?.clientId && term.job.clientId === req.user.id);
    const isAdmin = req.user?.role === 'ADMIN' || req.user?.role === 'SUPER_ADMIN';
    if (!isOwner && !isAdmin) throw ApiError.forbidden('Not authorized.');

    const company = await getCompanyConfig();
    const payload = buildCancellationFormPayload({ term, job: term.job, company });

    if (req.query.download === '1' || req.query.format === 'txt') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="Cancellation_Form_${term.reference}.txt"`);
      return res.send(payload.noticeText);
    }

    return ApiResponse.success(res, { cancellationForm: payload });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/customer/terms-to-sign/:id/cancel-within-14-days
 * Customer 14-day cancellation request feeding the P21 cancellation flow.
 */
export const requestCancellationWithin14Days = async (req, res, next) => {
  try {
    const termId = parseInt(req.params.id, 10);
    const term = await prisma.term.findUnique({
      where: { id: termId },
      include: { job: true },
    });
    if (!term || !term.job) throw ApiError.notFound('Terms agreement not found.');
    const isOwner = Boolean(term.job?.clientId && term.job.clientId === req.user.id);
    const isAdmin = req.user?.role === 'ADMIN' || req.user?.role === 'SUPER_ADMIN';
    if (!isOwner && !isAdmin) throw ApiError.forbidden('Not authorized.');

    const reason = String(req.body?.reason || 'Customer requested contract cancellation within 14-day cooling-off period').trim();

    const changeRequest = await prisma.bookingChangeRequest.create({
      data: {
        jobId: term.job.id,
        customerId: req.user.id,
        requestType: 'CANCEL',
        status: 'PENDING',
        reason,
      },
    });

    await logActivity({
      jobId: term.job.id,
      type: 'CANCELLATION_REQUESTED_14D',
      actorType: 'CUSTOMER',
      actorId: req.user.id,
      summary: `Customer requested 14-day cancellation for ${term.reference}`,
      metadata: { termId: term.id, changeRequestId: changeRequest.id },
    }).catch(() => {});

    return ApiResponse.created(res, { changeRequest }, '14-day cancellation request submitted.');
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/customer/terms-to-sign/:id/pdf
 * Stream the exact stored/generated SIGNED_TERMS PDF for the signed agreement.
 */
export const downloadSignedTermsPdf = async (req, res, next) => {
  try {
    const rawId = String(req.params.id || '').trim();
    const numericId = parseInt(rawId, 10);
    const term = !Number.isNaN(numericId) && numericId > 0
      ? await prisma.term.findUnique({ where: { id: numericId }, include: { job: true } })
      : await prisma.term.findFirst({ where: { reference: rawId }, include: { job: true } });

    if (!term) {
      throw ApiError.notFound('Terms agreement not found.');
    }

    const userId = req.user?.id;
    const userEmail = (req.user?.email || '').toLowerCase().trim();
    const isAdmin = req.user?.role === 'ADMIN' || req.user?.role === 'SUPER_ADMIN';
    const isOwner = Boolean(
      (term.job?.clientId && term.job.clientId === userId) ||
      (userEmail && (
        (term.clientEmail || '').toLowerCase().trim() === userEmail ||
        (term.job?.clientEmail || '').toLowerCase().trim() === userEmail
      ))
    );
    if (!isOwner && !isAdmin) {
      throw ApiError.forbidden('You do not have permission to download this agreement.');
    }
    if (!term.signed) {
      throw ApiError.badRequest('Terms of Engagement have not been signed yet.');
    }

    let doc = await prisma.document.findFirst({
      where: { jobId: term.jobId, type: 'SIGNED_TERMS' },
      orderBy: { createdAt: 'desc' },
    });
    let absPath = doc?.storagePath ? resolveStoragePath(doc.storagePath) : null;

    if (!doc || !absPath || !fs.existsSync(absPath)) {
      const generated = await generateAndStoreSignedTermsPdf({
        term,
        job: term.job,
        uploadedById: userId || null,
        customerSupplied: term.customerOrderFieldsJson || {},
      });
      doc = generated.document;
      absPath = resolveStoragePath(doc.storagePath);
    }

    const downloadName = (doc.originalName || `Signed_Terms_${term.job?.reference || term.reference}.pdf`).replace(/"/g, '');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    return fs.createReadStream(absPath).pipe(res);
  } catch (error) {
    next(error);
  }
};

