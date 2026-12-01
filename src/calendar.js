// זמן ישראל, ימי עבודה וחגים (לפי לוח עברי של הדפדפן, בלי ספריות חיצוניות)
export const TZ = 'Asia/Jerusalem';

const partsFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
});
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function israelNow(d = new Date()) {
  const p = Object.fromEntries(partsFmt.formatToParts(d).map((x) => [x.type, x.value]));
  return {
    dateKey: `${p.year}-${p.month}-${p.day}`,
    weekday: WD[p.weekday],
    minutes: Number(p.hour) * 60 + Number(p.minute),
  };
}

const hebFmt = new Intl.DateTimeFormat('en-u-ca-hebrew', { timeZone: 'UTC', day: 'numeric', month: 'long' });
function hebDate(dateKey) {
  const d = new Date(dateKey + 'T12:00:00Z');
  const p = Object.fromEntries(hebFmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { day: Number(p.day), month: p.month, weekday: d.getUTCDay() };
}
function addDays(dateKey, n) {
  const d = new Date(dateKey + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const HOLIDAYS = [
  ['Tishri', 1, 'ראש השנה'], ['Tishri', 2, 'ראש השנה'], ['Tishri', 10, 'יום כיפור'],
  ['Tishri', 15, 'סוכות'], ['Tishri', 22, 'שמחת תורה'],
  ['Nisan', 15, 'פסח'], ['Nisan', 21, 'שביעי של פסח'], ['Sivan', 6, 'שבועות'],
];
const EREV = [
  ['Elul', 29, 'ערב ראש השנה'], ['Tishri', 9, 'ערב יום כיפור'], ['Tishri', 14, 'ערב סוכות'],
  ['Tishri', 21, 'הושענא רבה'], ['Nisan', 14, 'ערב פסח'], ['Nisan', 20, 'ערב שביעי של פסח'], ['Sivan', 5, 'ערב שבועות'],
];

// יום העצמאות: ה' באייר, עם הזזות לפי היום בשבוע
function isIndependenceDay(dateKey) {
  const h = hebDate(dateKey);
  if (h.month !== 'Iyar') return false;
  const wd = h.weekday;
  if (h.day === 5) return wd !== 5 && wd !== 6 && wd !== 1; // לא שישי/שבת/שני
  if (h.day === 4 && wd === 4) return hebDate(addDays(dateKey, 1)).weekday === 5; // ה' באייר בשישי
  if (h.day === 3 && wd === 4) return true; // ה' באייר בשבת -> ג' באייר חמישי
  if (h.day === 6 && wd === 2) return true; // ה' באייר בשני -> ו' באייר שלישי
  return false;
}

export function holidayName(dateKey, includeErev) {
  const h = hebDate(dateKey);
  for (const [m, d, n] of HOLIDAYS) if (h.month === m && h.day === d) return n;
  if (isIndependenceDay(dateKey)) return 'יום העצמאות';
  if (includeErev) for (const [m, d, n] of EREV) if (h.month === m && h.day === d) return n;
  return null;
}

// מספר לאותיות עבריות: 21 -> כ״א, 787 -> תשפ״ז
function gematria(n) {
  const ones = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט'];
  const tens = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ'];
  const hundreds = ['', 'ק', 'ר', 'ש', 'ת'];
  let out = '';
  n = n % 1000;
  while (n >= 400) { out += 'ת'; n -= 400; }
  if (n >= 100) { out += hundreds[Math.floor(n / 100)]; n %= 100; }
  if (n === 15) out += 'טו';
  else if (n === 16) out += 'טז';
  else { out += tens[Math.floor(n / 10)] + ones[n % 10]; }
  return out.length === 1 ? out + '׳' : out.slice(0, -1) + '״' + out.slice(-1);
}

export function hebrewDateLabel(dateKey) {
  const d = new Date(dateKey + 'T12:00:00Z');
  const p = Object.fromEntries(new Intl.DateTimeFormat('he-u-ca-hebrew', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  const num = Object.fromEntries(new Intl.DateTimeFormat('en-u-ca-hebrew-nu-latn', { timeZone: 'UTC', day: 'numeric', year: 'numeric' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${gematria(Number(num.day))} ב${p.month.replace(/^ב/, '')} ${gematria(Number(num.year))}`;
}

export const DAY_NAMES = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

export function isWritingDay(dateKey, weekday, settings) {
  if (!settings.days.includes(weekday)) return { ok: false };
  if (settings.skipHolidays) {
    const n = holidayName(dateKey, settings.skipErev);
    if (n) return { ok: false, holiday: n };
  }
  return { ok: true };
}

// מחפש את מועד הכתיבה הבא (לתצוגה)
export function nextWritingSlot(settings, hasArticleToday) {
  const now = israelNow();
  for (let i = 0; i < 30; i++) {
    const key = addDays(now.dateKey, i);
    const wd = new Date(key + 'T12:00:00Z').getUTCDay();
    if (i === 0 && hasArticleToday) continue;
    if (!isWritingDay(key, wd, settings).ok) continue;
    return { dateKey: key, weekday: wd, today: i === 0, tomorrow: i === 1 };
  }
  return null;
}
