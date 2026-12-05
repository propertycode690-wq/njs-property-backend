const LONDON_TZ = 'Europe/London';

function getLondonParts(date) {
  const d = new Date(date);
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: LONDON_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: parts.hour === '24' ? 0 : Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/**
 * Convert a Europe/London wall-clock date ('YYYY-MM-DD') and time ('HH:MM') into the exact UTC Date,
 * accurately handling GMT (+00:00) vs BST (+01:00) DST transitions.
 */
export function londonLocalToUtc(dateStr, timeStr = '00:00') {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const [hh, mm] = String(timeStr).split(':').map(Number);

  // Initial UTC guess
  const guessMs = Date.UTC(y, m - 1, d, hh, mm, 0, 0);
  const lp = getLondonParts(new Date(guessMs));
  const renderedAsUtcMs = Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour, lp.minute, 0, 0);
  const offsetMs = renderedAsUtcMs - guessMs;

  const adjusted = new Date(guessMs - offsetMs);
  // Second pass for exact DST boundary edge
  const lp2 = getLondonParts(adjusted);
  const rendered2 = Date.UTC(lp2.year, lp2.month - 1, lp2.day, lp2.hour, lp2.minute, 0, 0);
  const offset2 = rendered2 - adjusted.getTime();
  if (offset2 !== offsetMs) {
    return new Date(guessMs - offset2);
  }
  return adjusted;
}

export function formatLondonDate(date) {
  const p = getLondonParts(date);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function formatLondonTime(date) {
  const p = getLondonParts(date);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function getLondonWeekday(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
}

export function addLondonDays(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function getLondonTodayRange() {
  const todayStr = formatLondonDate(new Date());
  const startUtc = londonLocalToUtc(todayStr, '00:00');
  const nextDayStr = addLondonDays(todayStr, 1);
  const endUtc = londonLocalToUtc(nextDayStr, '00:00');
  return { todayStr, startUtc, endUtc };
}
