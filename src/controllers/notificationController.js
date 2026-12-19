import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';

/**
 * Seed initial role-based notifications if none exist for this role/user
 */
async function seedDefaultNotificationsForRole(user) {
  if (!prisma?.notification) return;
  const existingCount = await prisma.notification.count({
    where: {
      OR: [
        { userId: user.id },
        { role: user.role, userId: null },
      ],
    },
  });

  if (existingCount > 0) return;

  const now = new Date();
  const formatTime = (minutesAgo) => {
    const d = new Date(now.getTime() - minutesAgo * 60 * 1000);
    return `${d.toLocaleDateString('en-GB')}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
  };

  let defaults = [];

  if (user.role === 'ADMIN') {
    defaults = [
      {
        role: 'ADMIN',
        title: 'RICS Level 2 Survey Booked',
        desc: 'Property inspection scheduled for 18 Highfield Ave, Surrey GU2 7YZ',
        type: 'booking',
        amount: '£650.00',
        read: false,
      },
      {
        role: 'ADMIN',
        title: 'Terms & Conditions Signed',
        desc: 'Client Emma Watson digitally signed contract for quotation #KQ-9042',
        type: 'terms',
        read: false,
      },
      {
        role: 'ADMIN',
        title: 'Payment Received',
        desc: 'Full advance payment received for Building Survey (Commercial, Mayfair)',
        type: 'payment',
        amount: '£1,450.00',
        read: true,
      },
      {
        role: 'ADMIN',
        title: 'Survey Report Uploaded',
        desc: 'Assigned Surveyor uploaded preliminary defect schedule',
        type: 'report',
        read: true,
      },
    ];
  } else if (user.role === 'SURVEYOR') {
    defaults = [
      {
        userId: user.id,
        role: 'SURVEYOR',
        title: 'New Survey Inspection Assigned',
        desc: 'Building Survey Level 3 allocated at 18 Highfield Ave, Surrey GU2 7YZ. Please review instruction notes.',
        type: 'booking',
        read: false,
      },
      {
        userId: user.id,
        role: 'SURVEYOR',
        title: 'Keyholder Access Logistics',
        desc: 'Access confirmed: Keys with Foxtons Mayfair Branch (Ref #FX-402). Concierge code available in job file.',
        type: 'booking',
        read: false,
      },
      {
        userId: user.id,
        role: 'SURVEYOR',
        title: 'Physical Survey Schedule Confirmed',
        desc: 'On-site property inspection confirmed with vendor for tomorrow 10:00 AM.',
        type: 'booking',
        read: true,
      },
      {
        userId: user.id,
        role: 'SURVEYOR',
        title: 'Defect Schedule Ready for Drafting',
        desc: 'Preliminary photos synced. Please complete the RICS standard report draft within 48 business hours.',
        type: 'report',
        read: true,
      },
    ];
  } else {
    // CUSTOMER - Do not seed artificial dummy notifications for real or new customer accounts
    defaults = [];
  }

  for (const item of defaults) {
    await prisma.notification.create({
      data: item,
    });
  }
}

/**
 * GET /api/v1/notifications
 * Fetch notifications filtered strictly for the authenticated user's role & ID
 */
export const getNotifications = async (req, res, next) => {
  try {
    const user = req.user;

    if (!prisma?.notification) {
      return ApiResponse.success(res, {
        notifications: [],
        unreadCount: 0,
        total: 0,
      });
    }

    // Fetch clean real notifications without injecting artificial demo data
    // await seedDefaultNotificationsForRole(user);

    const userEmail = (user.email || '').trim().toLowerCase();
    let userIds = [user.id];
    if (userEmail) {
      try {
        const matchingUsers = await prisma.user.findMany({
          where: { email: userEmail },
          select: { id: true },
        });
        userIds = Array.from(new Set([user.id, ...matchingUsers.map((u) => u.id)].filter(Boolean)));
      } catch (err) {
        console.error('[notificationController] Failed to query matching users by email:', err.message);
      }
    }

    const isSurveyor = (user.role || '').toLowerCase() === 'surveyor';
    const isAdmin = (user.role || '').toUpperCase() === 'ADMIN' || (user.role || '').toUpperCase() === 'SUPER_ADMIN';
    const isCustomer = !isAdmin && !isSurveyor;

    const userCreatedAt = user.createdAt ? new Date(user.createdAt) : null;

    // Load per-user clear/read timestamps & dismissed/read synthesized IDs from UserPreference
    let clearedBeforeByCat = {};
    let readBefore = 0;
    let dismissedLiveIds = new Set();
    let readLiveIds = new Set();
    try {
      const prefKeys = [
        'notification_cleared_before_all',
        'notification_cleared_before_surveys',
        'notification_cleared_before_finance',
        'notification_cleared_before_messages',
        'notification_dismissed_live_ids',
        'notification_read_before',
        'notification_read_live_ids',
      ];
      const prefs = await prisma.userPreference.findMany({
        where: { userId: user.id, scope: 'NOTIFICATIONS', name: { in: prefKeys } },
      });
      for (const p of prefs) {
        const val = p.filtersJson?.value;
        if (p.name === 'notification_dismissed_live_ids' && Array.isArray(val)) {
          for (const idVal of val) dismissedLiveIds.add(String(idVal));
        } else if (p.name === 'notification_read_live_ids' && Array.isArray(val)) {
          for (const idVal of val) readLiveIds.add(String(idVal));
        } else if (p.name === 'notification_read_before' && val) {
          const ts = new Date(val).getTime();
          if (!isNaN(ts)) readBefore = Math.max(readBefore, ts);
        } else if (val) {
          const cat = p.name.replace('notification_cleared_before_', '');
          const ts = new Date(val).getTime();
          if (!isNaN(ts)) clearedBeforeByCat[cat] = Math.max(clearedBeforeByCat[cat] || 0, ts);
        }
      }
    } catch {
      // ignore preference read error
    }

    const notifications = await prisma.notification.findMany({
      where: {
        dismissedAt: null,
        OR: [
          { userId: { in: userIds } },
          // Admin receives admin broadcast & unassigned operational alerts
          ...(isAdmin ? [{ role: 'ADMIN' }, { role: null, userId: null }, { role: 'SURVEYOR' }] : []),
          // Surveyor receives role-specific surveyor notifications
          ...(isSurveyor ? [{ role: 'SURVEYOR' }] : []),
          // Customers receive ONLY notifications explicitly addressed to their specific userId! Never global or unassigned broadcasts.
          ...(isCustomer ? [] : []),
        ],
        // Strict Account Registration Boundary: Never deliver notifications created before this user registered!
        ...(userCreatedAt && isCustomer ? { createdAt: { gte: userCreatedAt } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 40,
    });

    const clientTz = (() => {
      const h = req.headers['x-client-timezone'];
      if (!h || typeof h !== 'string') return undefined;
      try {
        Intl.DateTimeFormat(undefined, { timeZone: h });
        return h;
      } catch {
        // Harmless: client sent an unrecognised time zone identifier; fall back to server default
        return undefined;
      }
    })();

    const formatNotificationTimeStr = (dateInput) => {
      if (!dateInput) return '';
      const d = new Date(dateInput);
      if (isNaN(d.getTime())) return '';
      try {
        return `${d.toLocaleDateString('en-GB', clientTz ? { timeZone: clientTz } : undefined)}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...(clientTz ? { timeZone: clientTz } : {}) })}`;
      } catch {
        // Harmless: timezone locale conversion failed; fall back to standard en-GB UTC/local format
        return `${d.toLocaleDateString('en-GB')}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
      }
    };

    let formatted = notifications.map((n) => {
      const timeStr = formatNotificationTimeStr(n.createdAt);
      return {
        id: n.id,
        title: n.title,
        desc: n.desc,
        time: timeStr,
        createdAt: n.createdAt,
        read: n.read,
        type: n.type,
        amount: isSurveyor ? null : n.amount,
        link: n.link,
      };
    });

    // 2. Real-time Dynamic Action Aggregation from Database across the whole lifecycle
    try {
      const dynamicNotifs = [];

      const buildClientFileLink = ({ email, leadId, jobId, tab, fallback }) => {
        const params = new URLSearchParams();
        if (email) params.set('email', String(email).trim());
        if (leadId) params.set('leadId', String(leadId));
        if (jobId) params.set('jobId', String(jobId));
        if (tab) params.set('tab', tab);
        const qs = params.toString();
        return qs ? `/admin/client-file?${qs}` : fallback;
      };

      // A. Leads / Enquiries
      if (isAdmin) {
        const recentLeads = await prisma.lead.findMany({
          orderBy: { createdAt: 'desc' },
          take: 15,
        });
        for (const l of recentLeads) {
          const timeStr = formatNotificationTimeStr(l.createdAt);
          dynamicNotifs.push({
            id: `live-lead-${l.id}`,
            title: `📋 New Enquiry — ${l.clientName}`,
            desc: `Enquiry for ${l.serviceType} at ${l.propertyAddress}. Ref: ${l.reference}`,
            time: timeStr,
            createdAt: l.createdAt,
            read: false,
            type: 'enquiry',
            link: buildClientFileLink({
              email: l.clientEmail,
              leadId: l.id,
              fallback: '/admin/crm-and-leads',
            }),
          });
        }
      } else if (isCustomer && userEmail) {
        const clientLeads = await prisma.lead.findMany({
          where: {
            clientEmail: userEmail,
            ...(userCreatedAt ? { createdAt: { gte: userCreatedAt } } : {}),
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
        });
        for (const l of clientLeads) {
          const timeStr = formatNotificationTimeStr(l.createdAt);
          dynamicNotifs.push({
            id: `live-lead-${l.id}`,
            title: `📋 Survey Enquiry Registered (${l.reference})`,
            desc: `Your enquiry for ${l.serviceType} at ${l.propertyAddress} has been received. Quote estimation pending.`,
            time: timeStr,
            createdAt: l.createdAt,
            read: false,
            type: 'enquiry',
            link: '/customer/my-quotations',
          });
        }
      }

      // B. Quotations
      if (isAdmin) {
        const recentQuotes = await prisma.quote.findMany({
          include: { job: true, lead: true },
          orderBy: { updatedAt: 'desc' },
          take: 15,
        });
        for (const q of recentQuotes) {
          const clientName = q.job?.clientName || q.lead?.clientName || 'Customer';
          const address = q.job?.propertyAddress || q.lead?.propertyAddress || 'Property';
          const isAccepted = q.status === 'ACCEPTED' || !!q.acceptedAt;
          const timestamp = q.acceptedAt || q.updatedAt || q.createdAt;
          const timeStr = formatNotificationTimeStr(timestamp);

          const clientEmail = q.job?.clientEmail || q.lead?.clientEmail || '';
          const quoteClientLink = buildClientFileLink({
            email: clientEmail,
            leadId: q.leadId || q.job?.leadId,
            jobId: q.jobId,
            tab: 'quotes',
            fallback: '/admin/quotes',
          });

          if (isAccepted) {
            dynamicNotifs.push({
              id: `live-quote-acc-${q.id}`,
              title: `✅ Quote Accepted — ${clientName}`,
              desc: `Customer accepted quote ${q.reference} (£${q.totalAmount}) for ${address}. Ready for Terms.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'quote',
              amount: `£${q.totalAmount}`,
              link: quoteClientLink,
            });
          } else {
            dynamicNotifs.push({
              id: `live-quote-${q.id}`,
              title: `🏷️ Quote Issued — ${q.reference}`,
              desc: `Formal quote of £${q.totalAmount} dispatched to ${clientName} for ${address}.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'quote',
              amount: `£${q.totalAmount}`,
              link: quoteClientLink,
            });
          }
        }
      } else if (isCustomer && userEmail) {
        const clientQuotes = await prisma.quote.findMany({
          where: {
            OR: [
              { job: { clientEmail: userEmail } },
              { lead: { clientEmail: userEmail } },
            ],
            ...(userCreatedAt ? { createdAt: { gte: userCreatedAt } } : {}),
          },
          include: { job: true, lead: true },
          orderBy: { updatedAt: 'desc' },
          take: 10,
        });
        for (const q of clientQuotes) {
          const address = q.job?.propertyAddress || q.lead?.propertyAddress || 'Property';
          const isAccepted = q.status === 'ACCEPTED' || !!q.acceptedAt;
          const timestamp = q.acceptedAt || q.updatedAt || q.createdAt;
          const timeStr = formatNotificationTimeStr(timestamp);

          if (isAccepted) {
            dynamicNotifs.push({
              id: `live-quote-acc-${q.id}`,
              title: `✅ Quotation Accepted (${q.reference})`,
              desc: `You accepted the quotation for ${address}. RICS Terms are being generated.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'quote',
              amount: `£${q.totalAmount}`,
              link: '/customer/terms-to-sign',
            });
          } else {
            dynamicNotifs.push({
              id: `live-quote-${q.id}`,
              title: `🏷️ Official RICS Quotation Ready`,
              desc: `Your tailored quotation of £${q.totalAmount} for ${address} (${q.reference}) is ready to review.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'quote',
              amount: `£${q.totalAmount}`,
              link: '/customer/my-quotations',
            });
          }
        }
      }

      // C. Terms of Engagement (Admin & Customer only - Privacy Shield for Surveyors)
      if (isAdmin) {
        const recentTerms = await prisma.term.findMany({
          include: { job: true },
          orderBy: { updatedAt: 'desc' },
          take: 15,
        });
        for (const t of recentTerms) {
          const address = t.job?.propertyAddress || 'Subject Property';
          const timestamp = t.signedAt || t.updatedAt || t.createdAt;
          const timeStr = formatNotificationTimeStr(timestamp);

          const termClientLink = buildClientFileLink({
            email: t.clientEmail || t.job?.clientEmail,
            leadId: t.job?.leadId,
            jobId: t.jobId,
            tab: 'docs',
            fallback: '/admin/terms',
          });

          if (t.signed) {
            dynamicNotifs.push({
              id: `live-term-signed-${t.id}`,
              title: `✍️ Terms Signed by ${t.clientName}`,
              desc: `Client signed RICS Terms of Engagement for ${address} (Ref: ${t.reference}).`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'terms',
              link: termClientLink,
            });
          } else {
            dynamicNotifs.push({
              id: `live-term-${t.id}`,
              title: `📝 Terms Dispatched — ${t.reference}`,
              desc: `Terms sent to ${t.clientName} for ${address}. Awaiting electronic signature.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'terms',
              link: termClientLink,
            });
          }
        }
      } else if (isCustomer && userEmail) {
        const clientTerms = await prisma.term.findMany({
          where: {
            OR: [
              { clientEmail: userEmail },
              { job: { clientEmail: userEmail } },
            ],
            ...(userCreatedAt ? { createdAt: { gte: userCreatedAt } } : {}),
          },
          include: { job: true },
          orderBy: { updatedAt: 'desc' },
          take: 10,
        });
        for (const t of clientTerms) {
          const address = t.job?.propertyAddress || 'Subject Property';
          const timestamp = t.signedAt || t.updatedAt || t.createdAt;
          const timeStr = formatNotificationTimeStr(timestamp);

          if (t.signed) {
            dynamicNotifs.push({
              id: `live-term-signed-${t.id}`,
              title: `✍️ Contract Signed & Confirmed`,
              desc: `Your signed RICS terms for ${address} (${t.reference}) are confirmed and archived.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'terms',
              link: '/customer/terms-to-sign',
            });
          } else {
            dynamicNotifs.push({
              id: `live-term-${t.id}`,
              title: `📝 Terms of Engagement Ready to Sign`,
              desc: `Please review and digitally sign your agreement for ${address} (Ref: ${t.reference}).`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'terms',
              link: '/customer/terms-to-sign',
            });
          }
        }
      }

      // D. Invoices & Payments (Admin & Customer only - Privacy Shield for Surveyors)
      if (isAdmin) {
        const recentInvoices = await prisma.invoice.findMany({
          include: { job: true },
          orderBy: { updatedAt: 'desc' },
          take: 15,
        });
        for (const inv of recentInvoices) {
          const address = inv.job?.propertyAddress || 'Subject Property';
          const timestamp = inv.paidAt || inv.updatedAt || inv.createdAt;
          const timeStr = formatNotificationTimeStr(timestamp);

          if (inv.status === 'PAID') {
            dynamicNotifs.push({
              id: `live-inv-paid-${inv.id}`,
              title: `💳 Payment Received — ${inv.clientName}`,
              desc: `Payment of £${inv.total} confirmed for ${address} (Invoice #${inv.invoiceNumber}).`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'payment',
              amount: `£${inv.total}`,
              link: buildClientFileLink({
                email: inv.clientEmail || inv.job?.clientEmail,
                leadId: inv.job?.leadId,
                jobId: inv.jobId,
                tab: 'docs',
                fallback: '/admin/quotes',
              }),
            });
          }
        }
      } else if (isCustomer && userEmail) {
        const clientInvoices = await prisma.invoice.findMany({
          where: {
            OR: [
              { clientEmail: userEmail },
              { job: { clientEmail: userEmail } },
            ],
            ...(userCreatedAt ? { createdAt: { gte: userCreatedAt } } : {}),
          },
          include: { job: true },
          orderBy: { updatedAt: 'desc' },
          take: 10,
        });
        for (const inv of clientInvoices) {
          const address = inv.job?.propertyAddress || 'Subject Property';
          const timestamp = inv.paidAt || inv.updatedAt || inv.createdAt;
          const timeStr = formatNotificationTimeStr(timestamp);

          if (inv.status === 'PAID') {
            dynamicNotifs.push({
              id: `live-inv-paid-${inv.id}`,
              title: `💳 Payment Receipt & Confirmation`,
              desc: `Your payment of £${inv.total} for ${address} is confirmed. VAT Receipt #${inv.invoiceNumber} ready.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'payment',
              amount: `£${inv.total}`,
              link: '/customer/invoices-and-payments',
            });
          } else {
            dynamicNotifs.push({
              id: `live-inv-${inv.id}`,
              title: `🧾 Invoice Ready for Payment`,
              desc: `Advance invoice of £${inv.total} for ${address} (#${inv.invoiceNumber}) is pending settlement.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'payment',
              amount: `£${inv.total}`,
              link: '/customer/invoices-and-payments',
            });
          }
        }
      }

      // E. Jobs & Inspections (Allocations, Calendar Bookings, Reports)
      if (isAdmin) {
        const recentJobs = await prisma.job.findMany({
          include: { surveyor: true },
          orderBy: { updatedAt: 'desc' },
          take: 15,
        });
        for (const j of recentJobs) {
          const timestamp = j.qaApprovedAt || j.reportGeneratedAt || j.updatedAt || j.createdAt;
          const timeStr = formatNotificationTimeStr(timestamp);

          if (j.qaApprovedAt || j.stage === 'COMPLETED') {
            dynamicNotifs.push({
              id: `live-job-qa-${j.id}`,
              title: `✅ Report Delivered — ${j.reference}`,
              desc: `Certified survey report for ${j.propertyAddress} QA approved and delivered to ${j.clientName}.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'report',
              link: buildClientFileLink({
                email: j.clientEmail,
                leadId: j.leadId,
                jobId: j.id,
                tab: 'docs',
                fallback: '/admin/reports',
              }),
            });
          } else if (j.reportGeneratedAt || j.reportPdfUrl) {
            dynamicNotifs.push({
              id: `live-job-draft-${j.id}`,
              title: `📄 Survey Report Submitted to QA Desk`,
              desc: `Surveyor draft uploaded for ${j.propertyAddress} (${j.reference}). Ready for QA review.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'report',
              link: buildClientFileLink({
                email: j.clientEmail,
                leadId: j.leadId,
                jobId: j.id,
                tab: 'docs',
                fallback: '/admin/reports',
              }),
            });
          } else if (j.inspectionDate) {
            dynamicNotifs.push({
              id: `live-job-insp-${j.id}`,
              title: `📅 Inspection Booked: ${j.reference}`,
              desc: `Site inspection at ${j.propertyAddress} confirmed for ${new Date(j.inspectionDate).toLocaleDateString('en-GB')}${j.inspectionTime ? ' at ' + j.inspectionTime : ''}${j.surveyor?.name ? ' with ' + j.surveyor.name : ''}.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'booking',
              link: buildClientFileLink({
                email: j.clientEmail,
                leadId: j.leadId,
                jobId: j.id,
                tab: 'overview',
                fallback: '/admin/jobs',
              }),
            });
          } else if (j.surveyorId) {
            dynamicNotifs.push({
              id: `live-job-surv-${j.id}`,
              title: `👨‍💼 Surveyor Allocated: ${j.reference}`,
              desc: `${j.surveyor?.name || 'Surveyor'} allocated to inspect ${j.propertyAddress} for ${j.clientName}.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'booking',
              link: buildClientFileLink({
                email: j.clientEmail,
                leadId: j.leadId,
                jobId: j.id,
                tab: 'overview',
                fallback: '/admin/jobs',
              }),
            });
          }
        }
      } else if (isSurveyor) {
        const surveyorJobs = await prisma.job.findMany({
          where: {
            OR: [
              { surveyorId: user.id },
              { surveyor: { email: userEmail } },
            ],
          },
          orderBy: { updatedAt: 'desc' },
          take: 15,
        });
        for (const j of surveyorJobs) {
          const timestamp = j.qaApprovedAt || j.reportGeneratedAt || j.updatedAt || j.createdAt;
          const timeStr = formatNotificationTimeStr(timestamp);

          if (j.qaApprovedAt || j.stage === 'COMPLETE') {
            dynamicNotifs.push({
              id: `live-job-qa-${j.id}`,
              title: `✅ Report QA Approved & Dispatched`,
              desc: `Your survey report for ${j.propertyAddress} (${j.reference}) has passed QA audit and was delivered to client.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'report',
              link: '/surveyor/upload-reports',
            });
          } else if (j.reportGeneratedAt || j.reportPdfUrl) {
            dynamicNotifs.push({
              id: `live-job-draft-${j.id}`,
              title: `📄 Report Draft in Peer Review`,
              desc: `Report draft for ${j.propertyAddress} (${j.reference}) submitted to QA desk.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'report',
              link: '/surveyor/upload-reports',
            });
          } else if (j.inspectionDate) {
            dynamicNotifs.push({
              id: `live-job-insp-${j.id}`,
              title: `📅 Physical Survey Confirmed`,
              desc: `On-site inspection confirmed at ${j.propertyAddress} on ${new Date(j.inspectionDate).toLocaleDateString('en-GB')}${j.inspectionTime ? ' at ' + j.inspectionTime : ''}.${j.keyCollectionDetails ? ' Access: ' + j.keyCollectionDetails : ''}`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'booking',
              link: '/surveyor/my-calendar',
            });
          } else {
            dynamicNotifs.push({
              id: `live-job-alloc-${j.id}`,
              title: `🎯 New Survey Instruction Assigned`,
              desc: `You have been allocated ${j.serviceType} at ${j.propertyAddress} (Ref: ${j.reference}). Review file & access notes.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'booking',
              link: '/surveyor/dashboard',
            });
          }
        }
      } else if (isCustomer && userEmail) {
        const clientJobs = await prisma.job.findMany({
          where: {
            OR: [
              { clientId: user.id },
              { clientEmail: userEmail },
            ],
            ...(userCreatedAt ? { createdAt: { gte: userCreatedAt } } : {}),
          },
          include: { surveyor: true },
          orderBy: { updatedAt: 'desc' },
          take: 15,
        });
        for (const j of clientJobs) {
          const timestamp = j.qaApprovedAt || j.updatedAt || j.createdAt;
          const timeStr = formatNotificationTimeStr(timestamp);

          if (j.qaApprovedAt || j.stage === 'COMPLETE') {
            dynamicNotifs.push({
              id: `live-job-qa-${j.id}`,
              title: `🎉 Your RICS Survey Report is Ready!`,
              desc: `Your official certified survey report for ${j.propertyAddress} is published and ready to download.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'report',
              link: '/customer/my-reports',
            });
          } else if (j.reportPdfUrl || j.reportGeneratedAt) {
            const qaTime = j.reportGeneratedAt || timestamp;
            dynamicNotifs.push({
              id: `live-job-qareview-${j.id}`,
              title: `🛡️ Quality Assurance Review Underway`,
              desc: `Your draft RICS survey report for ${j.propertyAddress} has been submitted for Admin Quality Assurance review.`,
              time: formatNotificationTimeStr(qaTime),
              createdAt: qaTime,
              read: false,
              type: 'report',
              link: '/customer/track-my-survey',
            });
          } else if (j.stage === 'PREPARING_REPORT') {
            dynamicNotifs.push({
              id: `live-job-prep-${j.id}`,
              title: `🔍 Site Inspection Completed`,
              desc: `Physical inspection of ${j.propertyAddress} is completed and your survey report is now being prepared.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'booking',
              link: '/customer/track-my-survey',
            });
          } else if (j.inspectionDate) {
            dynamicNotifs.push({
              id: `live-job-insp-${j.id}`,
              title: `📅 Survey Appointment Booked`,
              desc: `Physical inspection of ${j.propertyAddress} scheduled for ${new Date(j.inspectionDate).toLocaleDateString('en-GB')}${j.inspectionTime ? ' at ' + j.inspectionTime : ''}.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'booking',
              link: '/customer/appointment-details',
            });
          } else if (j.surveyorId) {
            dynamicNotifs.push({
              id: `live-job-surv-${j.id}`,
              title: `👨‍💼 Surveyor Allocated`,
              desc: `An accredited RICS surveyor has been assigned to your survey at ${j.propertyAddress}.`,
              time: timeStr,
              createdAt: timestamp,
              read: false,
              type: 'booking',
              link: '/customer/assigned-surveyor',
            });
          }
        }
      }

      // Merge dynamic action notifications with de-duplication
      const existingKeys = new Set(
        formatted.map((f) => `${(f.title || '').trim().toLowerCase()}||${(f.desc || '').slice(0, 35).trim().toLowerCase()}`)
      );
      for (const dn of dynamicNotifs) {
        const key = `${(dn.title || '').trim().toLowerCase()}||${(dn.desc || '').slice(0, 35).trim().toLowerCase()}`;
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          formatted.push(dn);
        }
      }
    } catch (dynErr) {
      console.warn('Dynamic action notifications aggregation note:', dynErr.message);
    }

    // Privacy Shield for Surveyors: Block payments and terms signature notices
    if (isSurveyor) {
      formatted = formatted.filter((n) => {
        if (n.type === 'payment') return false;
        const title = (n.title || '').toLowerCase();
        const desc = (n.desc || '').toLowerCase();
        if (
          title.includes('payment') ||
          desc.includes('payment') ||
          title.includes('invoice') ||
          desc.includes('invoice') ||
          title.includes('paid') ||
          title.includes('£') ||
          desc.includes('£')
        ) {
          return false;
        }
        if (
          (title.includes('terms') || title.includes('contract')) &&
          (title.includes('signed') || desc.includes('signed'))
        ) {
          return false;
        }
        return true;
      });
    }

    // Live Unread Messages from Chat Hub - Ensure incoming messages alert the bell instantly
    try {
      const userRole = (user.role || 'CUSTOMER').toUpperCase();
      let unreadMessages = [];

      if (userRole === 'CUSTOMER' || userRole === 'SURVEYOR') {
        const convConditions = userIds.map((uid) => ({ conversationId: `conv-user-${uid}` }));
        convConditions.push({ conversationId: `conv-user-${user.id}` });
        convConditions.push({ conversationId: `conv-usr_${user.id}` });
        if (userEmail) {
          convConditions.push({ conversationId: { contains: userEmail } });
        }
        unreadMessages = await prisma.message.findMany({
          where: {
            OR: convConditions,
            readByCustomer: false,
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
        });
      } else if (userRole === 'ADMIN' || userRole === 'SUPER_ADMIN') {
        unreadMessages = await prisma.message.findMany({
          where: {
            readByAdmin: false,
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
        });
      }

      const existingNotifDescs = new Set(
        formatted
          .filter((n) => n.type === 'message')
          .map((n) => (n.desc || '').trim())
      );

      for (const msg of unreadMessages) {
        const cleanContent = (msg.content || '').trim();
        const snippet = cleanContent.length > 140 ? `${cleanContent.slice(0, 140)}...` : cleanContent;
        if (!existingNotifDescs.has(cleanContent) && !existingNotifDescs.has(snippet)) {
          const timeStr = formatNotificationTimeStr(msg.createdAt);
          const msgLink =
            userRole === 'SURVEYOR'
              ? '/surveyor/messages'
              : userRole === 'ADMIN'
              ? `/admin/messages?conversationId=${msg.conversationId}`
              : '/customer/messages';

          formatted.unshift({
            id: `msg-${msg.id}`,
            title: `💬 New Message from ${msg.senderName || 'Operations Desk'}`,
            desc: snippet || 'You have an unread message.',
            time: timeStr,
            createdAt: msg.createdAt,
            read: false,
            type: 'message',
            link: msgLink,
          });
        }
      }
    } catch (msgErr) {
      console.warn('Unread messages query in notifications notice:', msgErr.message);
    }

    // Attach explicit recipient identity on customer-scoped payloads so frontend privacy filters accept them cleanly
    if (isCustomer) {
      formatted = formatted.map((n) => ({
        ...n,
        userId: n.userId || user.id,
        recipientEmail: n.recipientEmail || userEmail || undefined,
      }));
    }

    // Filter out synthesized live/msg notifications cleared by this user or dismissed individually
    formatted = formatted.filter((n) => {
      if (dismissedLiveIds.has(String(n.id))) return false;
      const isSynthesized = typeof n.id === 'string' && (n.id.startsWith('live-') || n.id.startsWith('msg-'));
      if (!isSynthesized) return true;
      const ts = n.createdAt ? new Date(n.createdAt).getTime() : 0;
      if (!ts) return true;
      if (clearedBeforeByCat.all && ts <= clearedBeforeByCat.all) return false;
      const t = (n.type || '').toLowerCase();
      if (clearedBeforeByCat.messages && t === 'message' && ts <= clearedBeforeByCat.messages) return false;
      if (clearedBeforeByCat.surveys && (t === 'booking' || t === 'inspection' || t === 'report') && ts <= clearedBeforeByCat.surveys) return false;
      if (clearedBeforeByCat.finance && (t === 'quote' || t === 'enquiry' || t === 'terms' || t === 'payment') && ts <= clearedBeforeByCat.finance) return false;
      return true;
    }).map((n) => {
      if (n.read) return n;
      const isSynthesized = typeof n.id === 'string' && (n.id.startsWith('live-') || n.id.startsWith('msg-'));
      if (!isSynthesized) return n;
      const ts = n.createdAt ? new Date(n.createdAt).getTime() : 0;
      if (readLiveIds.has(String(n.id)) || (readBefore && ts && ts <= readBefore)) {
        return { ...n, read: true };
      }
      return n;
    });

    // Sort all notifications by timestamp descending so newest real action is always on top
    formatted.sort((a, b) => {
      const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return timeB - timeA;
    });

    const unreadCount = formatted.filter((n) => !n.read).length;

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');

    return ApiResponse.success(res, {
      notifications: formatted,
      unreadCount,
      role: user.role,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/notifications/:id/read
 * Mark a specific notification as read
 */
export const markAsRead = async (req, res, next) => {
  try {
    const rawId = String(req.params.id);

    if (rawId.startsWith('msg-')) {
      const msgId = parseInt(rawId.replace('msg-', ''), 10);
      if (!isNaN(msgId)) {
        await prisma.message.updateMany({
          where: { id: msgId },
          data: {
            readByCustomer: true,
            readByAdmin: req.user.role === 'ADMIN',
          },
        });
      }
      return ApiResponse.success(res, null, 'Message notification marked as read');
    }

    if (rawId.startsWith('live-')) {
      const prefKey = 'notification_read_live_ids';
      const existingPref = await prisma.userPreference.findFirst({
        where: { userId: req.user.id, scope: 'NOTIFICATIONS', name: prefKey },
      });
      const existingList = Array.isArray(existingPref?.filtersJson?.value)
        ? existingPref.filtersJson.value.map(String)
        : [];
      if (!existingList.includes(rawId)) {
        const updatedList = [...existingList.slice(-199), rawId];
        if (existingPref) {
          await prisma.userPreference.update({
            where: { id: existingPref.id },
            data: { filtersJson: { value: updatedList } },
          });
        } else {
          await prisma.userPreference.create({
            data: {
              userId: req.user.id,
              scope: 'NOTIFICATIONS',
              name: prefKey,
              filtersJson: { value: updatedList },
            },
          });
        }
      }
      return ApiResponse.success(res, null, 'Notification marked as read');
    }

    const id = parseInt(req.params.id, 10);
    if (!id || isNaN(id)) {
      throw ApiError.badRequest('Invalid notification ID');
    }

    const notification = await prisma.notification.findUnique({
      where: { id },
    });

    if (!notification) {
      throw ApiError.notFound('Notification not found');
    }

    // Role security check
    if (notification.userId && notification.userId !== req.user.id && req.user.role !== 'ADMIN') {
      throw ApiError.forbidden('Unauthorized access to this notification');
    }

    const updated = await prisma.notification.update({
      where: { id },
      data: { read: !notification.read },
    });

    return ApiResponse.success(res, { notification: updated }, 'Notification status updated');
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/notifications/mark-all-read
 * Mark all notifications for the current user and their role as read
 */
export const markAllAsRead = async (req, res, next) => {
  try {
    const user = req.user;
    const now = new Date();
    const userRole = (user.role || 'CUSTOMER').toUpperCase();
    const isAdmin = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN';
    const isSurveyor = userRole === 'SURVEYOR';

    const userEmail = (user.email || '').trim().toLowerCase();
    let userIds = [user.id];
    if (userEmail) {
      const matchingUsers = await prisma.user.findMany({
        where: { email: userEmail },
        select: { id: true },
      }).catch(() => []);
      userIds = Array.from(new Set([user.id, ...matchingUsers.map((u) => u.id)].filter(Boolean)));
    }

    await prisma.notification.updateMany({
      where: {
        OR: [
          { userId: { in: userIds } },
          ...(isAdmin ? [{ role: 'ADMIN' }, { role: null, userId: null }, { role: 'SURVEYOR' }] : []),
          ...(isSurveyor ? [{ role: 'SURVEYOR', userId: null }] : []),
        ],
        read: false,
      },
      data: { read: true },
    });

    const readPrefKey = 'notification_read_before';
    await prisma.userPreference.deleteMany({
      where: { userId: user.id, scope: 'NOTIFICATIONS', name: readPrefKey },
    });
    await prisma.userPreference.create({
      data: {
        userId: user.id,
        scope: 'NOTIFICATIONS',
        name: readPrefKey,
        filtersJson: { value: now.toISOString() },
      },
    });

    try {
      if (userRole === 'CUSTOMER' || userRole === 'SURVEYOR') {
        const convId = `conv-user-${user.id}`;
        await prisma.message.updateMany({
          where: {
            OR: [
              { conversationId: convId },
              { conversationId: `conv-usr_${user.id}` },
            ],
            readByCustomer: false,
          },
          data: { readByCustomer: true },
        });
      } else if (userRole === 'ADMIN' || userRole === 'SUPER_ADMIN') {
        await prisma.message.updateMany({
          where: { readByAdmin: false },
          data: { readByAdmin: true },
        });
      }
    } catch (msgErr) {
      console.error('[notificationController] Failed to mark messages as read:', msgErr.message);
    }

    return ApiResponse.success(res, null, 'All notifications marked as read');
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/notifications
 * Dispatch a new notification (Admin or Internal triggers)
 */
export const createNotification = async (req, res, next) => {
  try {
    const { userId, userEmail, recipientEmail, customerEmail, jobId, jobRef, role, title, desc, type = 'booking', amount, link } = req.body;

    if (!title || !desc) {
      throw ApiError.badRequest('Title and description are required');
    }

    let parsedUserId = null;
    if (userId) {
      const cleanNum = String(userId).replace(/^usr_/, '').replace(/^srv-/, '').replace(/[^0-9]/g, '');
      if (cleanNum) {
        parsedUserId = parseInt(cleanNum, 10);
      }
    }

    let targetEmail = recipientEmail || userEmail || customerEmail || (typeof userId === 'string' && userId.includes('@') ? userId : null);

    // Fallback: resolve target customer from jobId or jobRef if email/userId wasn't passed
    const validRole = role && ['ADMIN', 'SURVEYOR', 'CUSTOMER'].includes(String(role).toUpperCase())
      ? String(role).toUpperCase()
      : null;

    if (!parsedUserId && !targetEmail && validRole === 'CUSTOMER' && (jobId || jobRef)) {
      try {
        const refCandidate = jobRef || String(jobId);
        const numericId = jobId ? parseInt(jobId, 10) : NaN;
        const jobMatch = await prisma.job.findFirst({
          where: {
            OR: [
              ...(!isNaN(numericId) ? [{ id: numericId }] : []),
              { reference: String(refCandidate) },
            ],
          },
          select: { clientId: true, clientEmail: true },
        });
        if (jobMatch) {
          if (jobMatch.clientId) parsedUserId = jobMatch.clientId;
          if (jobMatch.clientEmail) targetEmail = jobMatch.clientEmail;
        }
      } catch (jobErr) {
        console.warn('[notificationController] Fallback job match failed:', jobErr.message);
      }
    }

    if (!parsedUserId && targetEmail) {
      try {
        const foundUser = await prisma.user.findFirst({
          where: { email: targetEmail.toLowerCase().trim() },
        });
        if (foundUser) {
          parsedUserId = foundUser.id;
        }
      } catch (userErr) {
        console.warn('[notificationController] Fallback user lookup failed:', userErr.message);
      }
    }

    // Deduplicate identical notifications sent within the last 60 seconds
    const recentCutoff = new Date(Date.now() - 60 * 1000);
    const existingRecent = await prisma.notification.findFirst({
      where: {
        role: validRole,
        userId: parsedUserId,
        title,
        createdAt: { gte: recentCutoff },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (existingRecent) {
      return ApiResponse.success(res, { notification: existingRecent }, 'Notification already logged');
    }

    const notification = await prisma.notification.create({
      data: {
        userId: parsedUserId,
        role: validRole,
        title,
        desc,
        type,
        amount: amount ? String(amount) : null,
        link,
      },
    });

    return ApiResponse.created(res, { notification }, 'Notification created successfully');
  } catch (error) {
    next(error);
  }
};

const CATEGORY_TYPES = {
  surveys: ['booking', 'inspection', 'report'],
  finance: ['quote', 'enquiry', 'terms', 'payment'],
  messages: ['message'],
};

/**
 * PATCH /api/v1/notifications/clear
 * Soft-clear notifications for the current user (optionally scoped to a category tab).
 * Never deletes AuditLog / ActivityEvent / other users' notifications.
 */
export const clearNotifications = async (req, res, next) => {
  try {
    const user = req.user;
    const rawCat = String(req.body?.category || 'all').toLowerCase().trim();
    const category = ['all', 'surveys', 'finance', 'messages'].includes(rawCat) ? rawCat : 'all';
    const types = CATEGORY_TYPES[category] || null;
    const now = new Date();

    const userRole = (user.role || 'CUSTOMER').toUpperCase();
    const isAdmin = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN';
    const isSurveyor = userRole === 'SURVEYOR';

    const userEmail = (user.email || '').trim().toLowerCase();
    let userIds = [user.id];
    if (userEmail) {
      const matchingUsers = await prisma.user.findMany({
        where: { email: userEmail },
        select: { id: true },
      }).catch(() => []);
      userIds = Array.from(new Set([user.id, ...matchingUsers.map((u) => u.id)].filter(Boolean)));
    }

    const ownerFilter = {
      OR: [
        { userId: { in: userIds } },
        ...(isAdmin ? [{ role: 'ADMIN' }, { role: null, userId: null }, { role: 'SURVEYOR' }] : []),
        ...(isSurveyor ? [{ role: 'SURVEYOR' }] : []),
      ],
    };

    const matching = await prisma.notification.findMany({
      where: {
        dismissedAt: null,
        ...ownerFilter,
        ...(types ? { type: { in: types } } : {}),
      },
      select: { id: true },
    });
    const clearedIds = matching.map((m) => m.id);

    if (clearedIds.length > 0) {
      await prisma.notification.updateMany({
        where: { id: { in: clearedIds } },
        data: { dismissedAt: now, read: true },
      });
    }

    const prefKey = `notification_cleared_before_${category}`;
    const existingPref = await prisma.userPreference.findFirst({
      where: { userId: user.id, scope: 'NOTIFICATIONS', name: prefKey },
    });
    const previousClearedBefore = existingPref?.filtersJson?.value || null;

    if (existingPref) {
      await prisma.userPreference.update({
        where: { id: existingPref.id },
        data: { filtersJson: { value: now.toISOString() } },
      });
    } else {
      await prisma.userPreference.create({
        data: {
          userId: user.id,
          scope: 'NOTIFICATIONS',
          name: prefKey,
          filtersJson: { value: now.toISOString() },
        },
      });
    }

    if (category === 'all' || category === 'messages') {
      if (isAdmin) {
        await prisma.message.updateMany({ where: { readByAdmin: false }, data: { readByAdmin: true } }).catch(() => {});
      } else {
        await prisma.message.updateMany({
          where: {
            OR: [{ conversationId: `conv-user-${user.id}` }, { conversationId: `conv-usr_${user.id}` }],
            readByCustomer: false,
          },
          data: { readByCustomer: true },
        }).catch(() => {});
      }
    }

    return ApiResponse.success(
      res,
      {
        clearedCount: clearedIds.length,
        clearedIds,
        category,
        clearedBefore: now.toISOString(),
        previousClearedBefore,
      },
      'Notifications cleared'
    );
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/notifications/restore
 * Undo soft-clear for the current user.
 */
export const restoreNotifications = async (req, res, next) => {
  try {
    const user = req.user;
    const rawIds = Array.isArray(req.body?.clearedIds) ? req.body.clearedIds : [];
    const ids = rawIds.map((x) => parseInt(x, 10)).filter((x) => !isNaN(x));
    const rawCat = String(req.body?.category || 'all').toLowerCase().trim();
    const category = ['all', 'surveys', 'finance', 'messages'].includes(rawCat) ? rawCat : 'all';
    const previousClearedBefore = req.body?.previousClearedBefore || null;

    const userRole = (user.role || 'CUSTOMER').toUpperCase();
    const isAdmin = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN';
    const isSurveyor = userRole === 'SURVEYOR';

    if (ids.length > 0) {
      await prisma.notification.updateMany({
        where: {
          id: { in: ids },
          OR: [
            { userId: user.id },
            ...(isAdmin ? [{ role: 'ADMIN', userId: null }, { role: null, userId: null }] : []),
            ...(isSurveyor ? [{ role: 'SURVEYOR', userId: null }] : []),
          ],
        },
        data: { dismissedAt: null },
      });
    }

    const prefKey = `notification_cleared_before_${category}`;
    if (previousClearedBefore) {
      const existingPref = await prisma.userPreference.findFirst({
        where: { userId: user.id, scope: 'NOTIFICATIONS', name: prefKey },
      });
      if (existingPref) {
        await prisma.userPreference.update({
          where: { id: existingPref.id },
          data: { filtersJson: { value: String(previousClearedBefore) } },
        });
      } else {
        await prisma.userPreference.create({
          data: {
            userId: user.id,
            scope: 'NOTIFICATIONS',
            name: prefKey,
            filtersJson: { value: String(previousClearedBefore) },
          },
        });
      }
    } else {
      await prisma.userPreference.deleteMany({
        where: { userId: user.id, scope: 'NOTIFICATIONS', name: prefKey },
      });
    }

    return ApiResponse.success(res, { restoredCount: ids.length }, 'Notifications restored');
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/v1/notifications/:id
 * Soft-dismiss a DB notification (or acknowledge dismissal of a synthesized alert)
 */
export const deleteNotification = async (req, res, next) => {
  try {
    const rawId = String(req.params.id || '').trim();
    const id = parseInt(rawId, 10);

    if (!/^\d+$/.test(rawId) || isNaN(id)) {
      const existingPref = await prisma.userPreference.findFirst({
        where: { userId: req.user.id, scope: 'NOTIFICATIONS', name: 'notification_dismissed_live_ids' },
      });
      let arr = Array.isArray(existingPref?.filtersJson?.value) ? existingPref.filtersJson.value : [];
      if (!arr.includes(rawId)) {
        arr = [rawId, ...arr].slice(0, 200);
        if (existingPref) {
          await prisma.userPreference.update({
            where: { id: existingPref.id },
            data: { filtersJson: { value: arr } },
          });
        } else {
          await prisma.userPreference.create({
            data: {
              userId: req.user.id,
              scope: 'NOTIFICATIONS',
              name: 'notification_dismissed_live_ids',
              filtersJson: { value: arr },
            },
          });
        }
      }
      return ApiResponse.success(res, null, 'Notification dismissed');
    }

    const notification = await prisma.notification.findUnique({ where: { id } });
    if (!notification) {
      throw ApiError.notFound('Notification not found');
    }

    const userRole = (req.user?.role || '').toUpperCase();
    const isAdmin = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN';
    if (!isAdmin && notification.userId && notification.userId !== req.user.id) {
      throw ApiError.forbidden('You are not authorized to delete this notification');
    }

    await prisma.notification.update({
      where: { id },
      data: { dismissedAt: new Date(), read: true },
    });
    return ApiResponse.success(res, null, 'Notification dismissed successfully');
  } catch (error) {
    next(error);
  }
};
