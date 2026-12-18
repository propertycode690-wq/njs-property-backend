import { formatLondonDate } from './londonTime.js';

/**
 * Central DTO allow-list helpers for Customer and Surveyor responses.
 * Prevents accidental leakage of internal notes, key collection details,
 * estate-agent commissions, financial margins, or draft reports.
 */

export const CUSTOMER_SURVEYOR_SELECT = {
  id: true,
  name: true,
  surveyorProfile: {
    select: {
      accreditation: true,
    },
  },
};

export const CUSTOMER_JOB_SELECT = {
  id: true,
  reference: true,
  stage: true,
  serviceType: true,
  propertyAddress: true,
  postcode: true,
  clientName: true,
  clientEmail: true,
  clientId: true,
  inspectionDate: true,
  inspectionTime: true,
  estimatedTurnaroundDays: true,
  reportDueDate: true,
  reportPdfUrl: true,
  reportGeneratedAt: true,
  qaApprovedAt: true,
  createdAt: true,
  updatedAt: true,
};

export const SURVEYOR_JOB_SELECT = {
  id: true,
  reference: true,
  stage: true,
  surveyorId: true,
  serviceType: true,
  propertyAddress: true,
  postcode: true,
  clientName: true,
  clientPhone: true,
  inspectionDate: true,
  inspectionTime: true,
  keyCollectionDetails: true,
  specialInstructions: true,
  estateAgentCompanyName: true,
  estateAgentName: true,
  estateAgentPhone: true,
  estateAgentEmail: true,
  vendorName: true,
  vendorPhone: true,
  accessInstructions: true,
  clientAccessNote: true,
  estimatedTurnaroundDays: true,
  reportDueDate: true,
  reportPdfUrl: true,
  reportGeneratedAt: true,
  qaApprovedAt: true,
  createdAt: true,
  updatedAt: true,
};

export const toCustomerSurveyorDTO = (surveyor) => {
  if (!surveyor) return null;
  const accreditation = surveyor.surveyorProfile?.accreditation || 'MRICS';
  return {
    name: surveyor.name,
    accreditation,
    verifiedCredential: `${accreditation} Chartered Surveyor`,
  };
};

export const toCustomerLeadDTO = (lead) => {
  if (!lead) return null;
  return {
    id: lead.id,
    reference: lead.reference,
    clientName: lead.clientName,
    clientEmail: lead.clientEmail,
    propertyAddress: lead.propertyAddress,
    postcode: lead.postcode,
    serviceType: lead.serviceType,
    propertyType: lead.propertyType,
    status: lead.status,
    createdAt: lead.createdAt,
  };
};

export const toCustomerQuoteDTO = (quote) => {
  if (!quote) return null;
  const dto = {
    id: quote.id,
    reference: quote.reference,
    jobId: quote.jobId,
    leadId: quote.leadId,
    baseFee: quote.baseFee !== undefined && quote.baseFee !== null ? Number(quote.baseFee) : null,
    vatRate: quote.vatRate !== undefined && quote.vatRate !== null ? Number(quote.vatRate) : 20,
    vatAmount: quote.vatAmount !== undefined && quote.vatAmount !== null ? Number(quote.vatAmount) : null,
    totalAmount: quote.totalAmount !== undefined && quote.totalAmount !== null ? Number(quote.totalAmount) : null,
    inclusions: quote.inclusions,
    status: quote.status,
    validUntil: quote.validUntil,
    acceptedAt: quote.acceptedAt,
    createdAt: quote.createdAt,
    updatedAt: quote.updatedAt,
  };
  if (quote.job) dto.job = toCustomerJobDTO(quote.job);
  if (quote.lead) dto.lead = toCustomerLeadDTO(quote.lead);
  return dto;
};

export const toCustomerInvoiceDTO = (invoice) => {
  if (!invoice) return null;
  const dto = {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    jobId: invoice.jobId,
    clientName: invoice.clientName,
    clientEmail: invoice.clientEmail,
    subtotal: invoice.subtotal !== undefined && invoice.subtotal !== null ? Number(invoice.subtotal) : 0,
    vatAmount: invoice.vatAmount !== undefined && invoice.vatAmount !== null ? Number(invoice.vatAmount) : 0,
    total: invoice.total !== undefined && invoice.total !== null ? Number(invoice.total) : 0,
    status: invoice.status,
    paymentMethod: invoice.paymentMethod,
    bacsReference: invoice.bacsReference,
    paidAt: invoice.paidAt,
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt,
  };
  if (invoice.job) {
    dto.job = toCustomerJobDTO(invoice.job);
    if (invoice.job.lead) {
      dto.job.lead = {
        clientType: invoice.job.lead.clientType,
        clientCompanyName: invoice.job.lead.clientCompanyName,
        clientCompanyAddress: invoice.job.lead.clientCompanyAddress,
        clientHomeAddress: invoice.job.lead.clientHomeAddress,
        clientHomePostcode: invoice.job.lead.clientHomePostcode,
        postcode: invoice.job.lead.postcode,
      };
    }
  }
  return dto;
};

export const toCustomerTermDTO = (term) => {
  if (!term) return null;
  const dto = {
    id: term.id,
    reference: term.reference,
    jobId: term.jobId,
    clientName: term.clientName,
    clientEmail: term.clientEmail,
    documentTitle: term.documentTitle,
    templateId: term.templateId || null,
    templateVersion: term.templateVersion || null,
    content: term.content,
    signed: Boolean(term.signed),
    signatureData: term.signatureData,
    signedAt: term.signedAt,
    createdAt: term.createdAt,
    updatedAt: term.updatedAt,
  };
  if (term.job) dto.job = toCustomerJobDTO(term.job);
  return dto;
};

export const toCustomerJobDTO = (job) => {
  if (!job) return null;
  const isReportReleased = job.stage === 'COMPLETE' && Boolean(job.qaApprovedAt);
  const dto = {
    id: job.id,
    reference: job.reference,
    stage: job.stage,
    serviceType: job.serviceType,
    propertyAddress: job.propertyAddress,
    postcode: job.postcode,
    clientName: job.clientName,
    clientEmail: job.clientEmail,
    clientId: job.clientId,
    inspectionDate: job.inspectionDate,
    inspectionTime: job.inspectionTime,
    estimatedTurnaroundDays: job.estimatedTurnaroundDays,
    reportPdfUrl: isReportReleased ? job.reportPdfUrl : null,
    reportGeneratedAt: isReportReleased ? job.reportGeneratedAt : null,
    qaApprovedAt: job.qaApprovedAt || null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };

  if (job.surveyor !== undefined) {
    dto.surveyor = toCustomerSurveyorDTO(job.surveyor);
  }
  if (Array.isArray(job.quotes)) {
    dto.quotes = job.quotes.map(toCustomerQuoteDTO);
  }
  if (Array.isArray(job.invoices)) {
    dto.invoices = job.invoices.map(toCustomerInvoiceDTO);
  }
  if (Array.isArray(job.terms)) {
    dto.terms = job.terms.map(toCustomerTermDTO);
  }

  return dto;
};

export const toSurveyorJobDTO = (job) => {
  if (!job) return null;
  const dto = {
    id: job.id,
    reference: job.reference,
    stage: job.stage,
    surveyorId: job.surveyorId ?? null,
    surveyor: job.surveyor ? { id: job.surveyor.id ?? null, name: job.surveyor.name } : null,
    quotedFee:
      Array.isArray(job.quotes) && job.quotes[0]?.baseFee != null
        ? Number(job.quotes[0].baseFee)
        : job.quotedFee != null
        ? Number(job.quotedFee)
        : null,
    jobNotes: Array.isArray(job.jobNotes)
      ? job.jobNotes.map((n) => ({
          id: n.id,
          noteType: n.noteType,
          content: n.content,
          authorName: n.author?.name || null,
          createdAt: n.createdAt,
        }))
      : [],
    serviceType: job.serviceType,
    propertyAddress: job.propertyAddress,
    postcode: job.postcode,
    clientName: job.clientName,
    clientPhone: job.clientPhone,
    inspectionDate: job.inspectionDate,
    inspectionTime: job.inspectionTime,
    keyCollectionDetails: job.keyCollectionDetails,
    specialInstructions: job.specialInstructions,
    estateAgentCompanyName: job.estateAgentCompanyName ?? job.company?.name ?? null,
    estateAgentName: job.estateAgentName ?? null,
    estateAgentPhone: job.estateAgentPhone ?? null,
    estateAgentEmail: job.estateAgentEmail ?? null,
    propertyLink:
      job.propertyLink ||
      (Array.isArray(job.terms) && job.terms[0]?.customerOrderFieldsJson?.propertyLink) ||
      null,
    vendorName: job.vendorName ?? null,
    vendorPhone: job.vendorPhone ?? null,
    accessInstructions: job.accessInstructions ?? null,
    accessArrangement: job.accessArrangement ?? null,
    keyholderName: job.keyholderName ?? null,
    keyholderPhone: job.keyholderPhone ?? null,
    keyholderEmail: job.keyholderEmail ?? null,
    parkingDetails: job.parkingDetails ?? null,
    clientAccessNote: job.clientAccessNote ?? null,
    estimatedTurnaroundDays: job.estimatedTurnaroundDays,
    reportDueDate: job.reportDueDate || null,
    reportDueDateYmd: job.reportDueDate ? formatLondonDate(job.reportDueDate) : null,
    reportPdfUrl: job.reportPdfUrl,
    reportGeneratedAt: job.reportGeneratedAt,
    qaApprovedAt: job.qaApprovedAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
  if (job.company) {
    dto.company = {
      name: job.company.name,
      branchName: job.company.branchName,
      keyCollectionProtocol: job.company.keyCollectionProtocol,
    };
  }
  if (job.client) {
    dto.client = {
      name: job.client.name,
      phone: job.client.phone,
    };
  }
  if (job.inspectedAt !== undefined) dto.inspectedAt = job.inspectedAt;
  if (job.slaDeadline !== undefined) dto.slaDeadline = job.slaDeadline;
  if (job.siteEvidence !== undefined) dto.siteEvidence = job.siteEvidence;
  return dto;
};

export const getCustomerOwnerFilter = (user) => ({
  clientId: user?.id ? Number(user.id) : -1,
});
