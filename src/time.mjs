// Time helpers. Every timestamp is stored in UTC; a "day" is an Africa/Cairo day.
const TZ = 'Africa/Cairo';

const partsFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

/** UTC instant -> Cairo wall-clock parts */
export function cairoParts(utcMs = Date.now()) {
  const p = {};
  for (const { type, value } of partsFmt.formatToParts(new Date(utcMs))) {
    if (type !== 'literal') p[type] = value;
  }
  return {
    year: Number(p.year), month: Number(p.month), day: Number(p.day),
    hour: Number(p.hour === '24' ? '00' : p.hour),
    minute: Number(p.minute), second: Number(p.second),
  };
}

/** how far Cairo wall clock is ahead of UTC at this instant, in ms */
function offsetMs(utcMs) {
  const p = cairoParts(utcMs);
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asIfUtc - Math.floor(utcMs / 1000) * 1000;
}

/** 'YYYY-MM-DD' (Cairo) -> UTC ms of local midnight */
export function cairoMidnightUtc(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  let guess = Date.UTC(y, m - 1, d, 0, 0, 0);
  for (let i = 0; i < 4; i++) {
    const next = Date.UTC(y, m - 1, d, 0, 0, 0) - offsetMs(guess);
    if (next === guess) break;
    guess = next;
  }
  return guess;
}

export function todayCairo(utcMs = Date.now()) {
  const p = cairoParts(utcMs);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** [startUtcISO, endUtcISO) covering one Cairo calendar day */
export function cairoDayRange(dateStr) {
  const day = dateStr || todayCairo();
  const start = cairoMidnightUtc(day);
  const [y, m, d] = day.split('-').map(Number);
  const nextDay = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const end = cairoMidnightUtc(nextDay);
  return { day, start: new Date(start).toISOString(), end: new Date(end).toISOString() };
}

export function nowIso() {
  return new Date().toISOString();
}

/** ISO UTC -> readable Cairo time, e.g. "20/12/2026 - 1:24 م" */
export function fmtCairo(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const date = new Intl.DateTimeFormat('ar-EG', {
    timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric',
  }).format(d);
  const time = new Intl.DateTimeFormat('ar-EG', {
    timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: true,
  }).format(d);
  return `${date} - ${time}`;
}

export { TZ };
