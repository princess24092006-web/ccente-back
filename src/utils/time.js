const LIMA_TIMEZONE = 'America/Lima';

const SALON_OPEN_MIN = 9 * 60;           // 09:00
const SALON_LAST_START_MIN = 19 * 60 + 30; // 19:30
const SALON_CLOSE_MIN = 21 * 60;         // 21:00
const SLOT_STEP_MIN = 30;

function timeStrToMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(timeStr.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

function minutesToTimeStr(totalMinutes) {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Obtiene fecha y hora actual en zona horaria America/Lima (GMT-5),
 * independiente de la zona horaria del sistema operativo o servidor cloud.
 */
function getLimaNowParts(referenceDate = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: LIMA_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const parts = {};
  for (const part of formatter.formatToParts(referenceDate)) {
    if (part.type !== 'literal') {
      parts[part.type] = part.value;
    }
  }

  const hour = Number(parts.hour === '24' ? '00' : parts.hour);
  const minute = Number(parts.minute);
  return {
    dateIso: `${parts.year}-${parts.month}-${parts.day}`,
    minutesOfDay: hour * 60 + minute,
    timeStr: minutesToTimeStr(hour * 60 + minute),
  };
}

function getLimaTodayIso() {
  return getLimaNowParts().dateIso;
}

function getLimaNowMinutes() {
  return getLimaNowParts().minutesOfDay;
}

function isValidIsoDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return false;
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

module.exports = {
  LIMA_TIMEZONE,
  SALON_OPEN_MIN,
  SALON_LAST_START_MIN,
  SALON_CLOSE_MIN,
  SLOT_STEP_MIN,
  timeStrToMinutes,
  minutesToTimeStr,
  getLimaNowParts,
  getLimaTodayIso,
  getLimaNowMinutes,
  isValidIsoDate,
};
