import { describe, expect, test } from "bun:test";

import {
  differenceInCalendarDays,
  formatFullDay,
  formatMonthDay,
  formatShortNumericDate,
  formatThreadDateTime,
  formatTime12h,
  formatWeekday,
  isSameDay,
  isSameWeek,
  isToday,
  isYesterday,
} from "./date-format";

describe("date-format", () => {
  test("formats 12-hour clock times including midnight and noon", () => {
    expect(formatTime12h(new Date(2026, 9, 9, 0, 5))).toBe("12:05 AM");
    expect(formatTime12h(new Date(2026, 9, 9, 9, 0))).toBe("9:00 AM");
    expect(formatTime12h(new Date(2026, 9, 9, 12, 0))).toBe("12:00 PM");
    expect(formatTime12h(new Date(2026, 9, 9, 20, 12))).toBe("8:12 PM");
  });

  test("formats dates matching date-fns tokens", () => {
    const d = new Date(2026, 9, 1, 9, 0); // Thu Oct 1, 2026
    expect(formatWeekday(d)).toBe("Thursday");
    expect(formatShortNumericDate(d)).toBe("10/1/26");
    expect(formatMonthDay(d)).toBe("Oct 1");
    expect(formatFullDay(d)).toBe("Thursday, October 1");
    expect(formatThreadDateTime(d)).toBe("Thu, Oct 1 at 9:00 AM");
  });

  test("computes calendar day differences and week boundaries", () => {
    // Sun Oct 4, 2026 through Sat Oct 10, 2026 are one Sunday-start week.
    const satBefore = new Date(2026, 9, 3, 23, 59);
    const sunStart = new Date(2026, 9, 4, 0, 1);
    const fri = new Date(2026, 9, 9, 11, 0);
    const thu = new Date(2026, 9, 8, 22, 0);

    expect(differenceInCalendarDays(fri, thu)).toBe(1);
    expect(differenceInCalendarDays(fri, fri)).toBe(0);
    expect(isSameDay(fri, new Date(2026, 9, 9, 23, 59))).toBe(true);
    expect(isSameDay(fri, thu)).toBe(false);
    expect(isToday(fri, fri.getTime())).toBe(true);
    expect(isYesterday(thu, fri.getTime())).toBe(true);
    expect(isYesterday(sunStart, fri.getTime())).toBe(false);
    expect(isSameWeek(sunStart, fri)).toBe(true);
    expect(isSameWeek(satBefore, sunStart)).toBe(false);
  });
});
