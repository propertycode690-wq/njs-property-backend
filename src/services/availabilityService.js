import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import {
  londonLocalToUtc,
  formatLondonDate,
  formatLondonTime,
  getLondonWeekday,
  addLondonDays,
} from '../utils/londonTime.js';
import { sendInspectionBookedEmail } from './emailService.js';
import { clearHistoryCache } from './dashboardHistoryService.js';

export async function getSchedulingSettings() {
  const rows = await prisma.systemSetting.findMany({
    where: { key: { in: ['travel_buffer_minutes', 'appointment_duration_minutes'] } },
  });
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    travelBufferMinutes: Math.max(0, parseInt(map.travel_buffer_minutes || '30', 10) || 30),
    appointmentDurationMinutes: Math.max(30, parseInt(map.appointment_duration_minutes || '120', 10) || 120),
  };
}

export function postcodeMatchesCoverage(postcodesCovered, targetPostcode) {
  if (!targetPostcode) return false;
  const cleanTarget = String(targetPostcode).trim().toUpperCase();
  const outward = cleanTarget.split(/\s+/)[0];
  const area = outward.replace(/\d.*$/, '');

  const covered = String(postcodesCovered || '')
    .split(',')
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);

  if (covered.includes('ALL') || covered.includes('*')) return true;

  return covered.some((prefix) => {
    if (cleanTarget.startsWith(prefix) || outward === prefix || area === prefix) return true;
    return false;
  });
}

export function isSurveyorQualified(profile, serviceType) {
  if (!profile?.qualifications || !String(profile.qualifications).trim()) return true;
  if (!serviceType) return true;
  const target = String(serviceType).toLowerCase();
  const quals = String(profile.qualifications)
    .split(',')
    .map((q) => q.trim().toLowerCase())
    .filter(Boolean);
  return quals.some((q) => target.includes(q) || q.includes(target));
}

/**
 * Find eligible, admin-verified (piiValidated === true) surveyors and score them for auto-allocation.
 */
export async function getEligibleSurveyors({ postcode, service }) {
  const surveyors = await prisma.user.findMany({
    where: {
      role: 'SURVEYOR',
      status: 'ACTIVE',
      surveyorProfile: {
        is: {
          available: true,
          piiValidated: true,
        },
      },
    },
    include: {
      surveyorProfile: true,
    },
  });

  const activeJobCounts = await prisma.job.groupBy({
    by: ['surveyorId'],
    where: {
      surveyorId: { in: surveyors.map((s) => s.id) },
      stage: { in: ['BOOKED', 'INSPECTED', 'DRAFTING', 'QA_REVIEW'] },
    },
    _count: { id: true },
  });
  const loadMap = Object.fromEntries(activeJobCounts.map((c) => [c.surveyorId, c._count.id]));

  const eligible = [];
  for (const s of surveyors) {
    const prof = s.surveyorProfile;
    const currentLoad = loadMap[s.id] ?? prof.activeLoad ?? 0;
    const maxLoad = prof.maxLoad || 10;

    if (currentLoad >= maxLoad) continue;
    if (postcode && !postcodeMatchesCoverage(prof.postcodesCovered, postcode)) continue;
    if (service && !isSurveyorQualified(prof, service)) continue;

    const cleanTarget = String(postcode || '').trim().toUpperCase();
    const coveredList = String(prof.postcodesCovered || '').split(',').map((p) => p.trim().toUpperCase());
    const exactDistrictMatch = coveredList.some((p) => p && cleanTarget.startsWith(p) && p.length >= 3);
    const postcodeScore = exactDistrictMatch ? 40 : 25;
    const qualificationScore = prof.qualifications ? 30 : 20;
    const workloadScore = Math.max(0, Math.round(((maxLoad - currentLoad) / maxLoad) * 30));
    const totalScore = postcodeScore + qualificationScore + workloadScore;

    eligible.push({
      surveyor: s,
      profile: prof,
      currentLoad,
      maxLoad,
      score: totalScore,
      reasoning: `Postcode match (${postcodeScore}pts), qualification (${qualificationScore}pts), workload headroom ${currentLoad}/${maxLoad} (${workloadScore}pts)`,
    });
  }

  eligible.sort((a, b) => b.score - a.score);
  return eligible;
}

function timeToMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

function minutesToTime(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Compute real free slots for eligible surveyors between [from, to] (London dates YYYY-MM-DD).
 */
export async function getAvailableSlots({ postcode, service, from, to }) {
  const { travelBufferMinutes, appointmentDurationMinutes } = await getSchedulingSettings();
  const eligible = await getEligibleSurveyors({ postcode, service });
  if (eligible.length === 0) return [];

  const surveyorIds = eligible.map((e) => e.surveyor.id);
  const rangeStart = londonLocalToUtc(from, '00:00');
  const rangeEnd = londonLocalToUtc(addLondonDays(to, 1), '00:00');

  const [availabilities, timeOffs, appointments] = await Promise.all([
    prisma.availability.findMany({
      where: { surveyorId: { in: surveyorIds }, active: true },
    }),
    prisma.timeOff.findMany({
      where: {
        surveyorId: { in: surveyorIds },
        from: { lt: rangeEnd },
        to: { gt: rangeStart },
      },
    }),
    prisma.appointment.findMany({
      where: {
        surveyorId: { in: surveyorIds },
        status: 'SCHEDULED',
        start: { lt: rangeEnd },
        end: { gt: rangeStart },
      },
    }),
  ]);

  const bufferMs = travelBufferMinutes * 60 * 1000;
  const slots = [];

  let cursor = from;
  for (let guard = 0; guard < 62 && cursor <= to; guard++) {
    const weekday = getLondonWeekday(cursor);

    for (const item of eligible) {
      const sid = item.surveyor.id;
      const dayAvails = availabilities.filter((a) => a.surveyorId === sid && a.weekday === weekday);

      for (const av of dayAvails) {
        const startMin = timeToMinutes(av.startTime);
        const endMin = timeToMinutes(av.endTime);

        for (let m = startMin; m + appointmentDurationMinutes <= endMin; m += appointmentDurationMinutes) {
          const sTime = minutesToTime(m);
          const eTime = minutesToTime(m + appointmentDurationMinutes);
          const slotStart = londonLocalToUtc(cursor, sTime);
          const slotEnd = londonLocalToUtc(cursor, eTime);

          // Check TimeOff overlap
          const onTimeOff = timeOffs.some(
            (t) => t.surveyorId === sid && t.from < slotEnd && t.to > slotStart
          );
          if (onTimeOff) continue;

          // Check Appointment overlap including travel buffer
          const hasOverlap = appointments.some((ap) => {
            if (ap.surveyorId !== sid) return false;
            const bufferedStart = new Date(ap.start.getTime() - bufferMs);
            const bufferedEnd = new Date(ap.end.getTime() + bufferMs);
            return bufferedStart < slotEnd && bufferedEnd > slotStart;
          });
          if (hasOverlap) continue;

          slots.push({
            surveyorId: sid,
            surveyorName: item.surveyor.name,
            ricsNumber: item.profile.ricsNumber || null,
            londonDate: cursor,
            startTime: sTime,
            endTime: eTime,
            start: slotStart.toISOString(),
            end: slotEnd.toISOString(),
            label: `${cursor} ${sTime}–${eTime} (Europe/London)`,
          });
        }
      }
    }

    cursor = addLondonDays(cursor, 1);
  }

  slots.sort((a, b) => new Date(a.start) - new Date(b.start));
  return slots;
}

/**
 * Overlap-safe, transactionally locked Appointment booking.
 * Prevents double booking even under simultaneous concurrent requests.
 */
export async function bookAppointmentAtomic({
  jobId,
  surveyorId,
  start,
  end,
  createdById = null,
  accessDetails = {},
}) {
  const startDt = new Date(start);
  const endDt = new Date(end);
  if (Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime()) || endDt <= startDt) {
    throw ApiError.badRequest('Valid appointment start and end times are required');
  }

  const { travelBufferMinutes } = await getSchedulingSettings();
  const bufferMs = travelBufferMinutes * 60 * 1000;
  const bufferedStart = new Date(startDt.getTime() - bufferMs);
  const bufferedEnd = new Date(endDt.getTime() + bufferMs);

  const result = await prisma.$transaction(async (tx) => {
    // Row lock on surveyor_profiles serializes concurrent bookings for this surveyor
    await tx.$queryRaw`SELECT id FROM surveyor_profiles WHERE userId = ${surveyorId} FOR UPDATE`;

    const profile = await tx.surveyorProfile.findUnique({
      where: { userId: surveyorId },
      include: { user: { select: { id: true, name: true, email: true } } },
    });
    if (!profile || !profile.piiValidated) {
      throw ApiError.badRequest('Selected surveyor is not verified or unavailable.');
    }

    // Check TimeOff overlap
    const timeOffConflict = await tx.timeOff.findFirst({
      where: {
        surveyorId,
        from: { lt: endDt },
        to: { gt: startDt },
      },
    });
    if (timeOffConflict) {
      throw ApiError.conflict(`Surveyor is on time off (${timeOffConflict.reason || 'Unavailable'}) during this slot.`);
    }

    // Check overlapping SCHEDULED appointments (with travel buffer)
    const overlap = await tx.appointment.findFirst({
      where: {
        surveyorId,
        status: 'SCHEDULED',
        start: { lt: bufferedEnd },
        end: { gt: bufferedStart },
      },
    });
    if (overlap) {
      throw ApiError.conflict('This slot overlaps an existing scheduled appointment (including travel buffer).');
    }

    let appointment;
    try {
      appointment = await tx.appointment.create({
        data: {
          jobId,
          surveyorId,
          start: startDt,
          end: endDt,
          status: 'SCHEDULED',
          createdById,
        },
      });
    } catch (err) {
      if (err?.code === 'P2002') {
        throw ApiError.conflict('This appointment slot has already been booked.');
      }
      throw err;
    }

    const londonTimeRange = `${formatLondonTime(startDt)} - ${formatLondonTime(endDt)}`;
    const updatedJob = await tx.job.update({
      where: { id: jobId },
      data: {
        surveyorId,
        inspectionDate: startDt,
        inspectionTime: londonTimeRange,
        stage: 'BOOKED',
        ...(accessDetails.estateAgentName !== undefined ? { estateAgentName: accessDetails.estateAgentName } : {}),
        ...(accessDetails.estateAgentPhone !== undefined ? { estateAgentPhone: accessDetails.estateAgentPhone } : {}),
        ...(accessDetails.estateAgentEmail !== undefined ? { estateAgentEmail: accessDetails.estateAgentEmail } : {}),
        ...(accessDetails.vendorName !== undefined ? { vendorName: accessDetails.vendorName } : {}),
        ...(accessDetails.vendorPhone !== undefined ? { vendorPhone: accessDetails.vendorPhone } : {}),
        ...(accessDetails.accessInstructions !== undefined ? { accessInstructions: accessDetails.accessInstructions } : {}),
      },
    });

    const activeCount = await tx.job.count({
      where: { surveyorId, stage: { in: ['BOOKED', 'INSPECTED', 'DRAFTING', 'QA_REVIEW'] } },
    });
    await tx.surveyorProfile.update({
      where: { userId: surveyorId },
      data: { activeLoad: activeCount },
    });

    await tx.auditLog.create({
      data: {
        jobId,
        userId: createdById,
        action: 'APPOINTMENT_BOOKED',
        details: `Booked ${formatLondonDate(startDt)} ${londonTimeRange} (Europe/London) with ${profile.user.name}.`,
      },
    });

    return { appointment, job: updatedJob, surveyor: profile.user };
  });

  clearHistoryCache();

  // Dispatch confirmation email & log in EmailLog (deduped)
  if (result.job.clientEmail && result.job.clientEmail.includes('@')) {
    const dedupeKey = `APPT_CONFIRM_appt_${result.appointment.id}_CUSTOMER`;
    const alreadyLogged = await prisma.emailLog.findUnique({ where: { dedupeKey } });
    if (!alreadyLogged) {
      const emailRes = await sendInspectionBookedEmail({
        to: result.job.clientEmail,
        clientName: result.job.clientName,
        jobRef: result.job.reference,
        propertyAddress: result.job.propertyAddress,
        surveyType: result.job.serviceType,
        inspectionDate: formatLondonDate(startDt),
        inspectionTime: result.job.inspectionTime,
        surveyorName: result.surveyor.name,
      }).catch((e) => ({ success: false, error: e.message }));

      await prisma.emailLog.create({
        data: {
          jobId: result.job.id,
          appointmentId: result.appointment.id,
          recipientEmail: result.job.clientEmail,
          recipientRole: 'CUSTOMER',
          templateKey: 'APPOINTMENT_CONFIRMATION',
          dedupeKey,
          status: emailRes?.success ? 'SENT' : 'FAILED',
          errorMessage: emailRes?.error || null,
        },
      }).catch(() => {});
    }
  }

  return result;
}
