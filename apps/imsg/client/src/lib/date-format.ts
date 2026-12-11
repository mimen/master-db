const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const SHORT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DAY_MS = 86_400_000;

function toDate(value: number | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

/** Local calendar day index (DST-safe, matching date-fns differenceInCalendarDays). */
function localDayNumber(date: Date): number {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

export function differenceInCalendarDays(later: number | Date, earlier: number | Date): number {
  return localDayNumber(toDate(later)) - localDayNumber(toDate(earlier));
}

export function isSameDay(a: number | Date, b: number | Date): boolean {
  const da = toDate(a);
  const db = toDate(b);
  return da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth() && da.getDate() === db.getDate();
}

export function isToday(value: number | Date, now = Date.now()): boolean {
  return isSameDay(value, now);
}

export function isYesterday(value: number | Date, now = Date.now()): boolean {
  return differenceInCalendarDays(now, value) === 1;
}

/** Sunday-start week check, matching date-fns isSameWeek default (weekStartsOn: 0). */
export function isSameWeek(a: number | Date, b: number | Date): boolean {
  const da = toDate(a);
  const db = toDate(b);
  return localDayNumber(da) - da.getDay() === localDayNumber(db) - db.getDay();
}

/** Formats a local Date as "h:mm a" (e.g. "9:05 AM", "12:30 PM"). */
export function formatTime12h(date: Date): string {
  const hours24 = date.getHours();
  const period = hours24 >= 12 ? "PM" : "AM";
  const hours12 = hours24 % 12 || 12;
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours12}:${minutes} ${period}`;
}

/** Formats a local Date as "EEEE" (e.g. "Friday"). */
export function formatWeekday(date: Date): string {
  return WEEKDAYS[date.getDay()] ?? "Sunday";
}

/** Formats a local Date as "M/d/yy" (e.g. "8/20/26"). */
export function formatShortNumericDate(date: Date): string {
  const yy = String(date.getFullYear()).slice(-2).padStart(2, "0");
  return `${date.getMonth() + 1}/${date.getDate()}/${yy}`;
}

/** Formats a local Date as "MMM d" (e.g. "Oct 1"). */
export function formatMonthDay(date: Date): string {
  return `${SHORT_MONTHS[date.getMonth()] ?? "Jan"} ${date.getDate()}`;
}

/** Formats a local Date as "EEEE, MMMM d" (e.g. "Friday, October 9"). */
export function formatFullDay(date: Date): string {
  return `${formatWeekday(date)}, ${MONTHS[date.getMonth()] ?? "January"} ${date.getDate()}`;
}

/** Formats a local Date as "EEE, MMM d 'at' h:mm a" (e.g. "Thu, Oct 1 at 9:00 AM"). */
export function formatThreadDateTime(date: Date): string {
  const weekday = SHORT_WEEKDAYS[date.getDay()] ?? "Sun";
  return `${weekday}, ${formatMonthDay(date)} at ${formatTime12h(date)}`;
}
