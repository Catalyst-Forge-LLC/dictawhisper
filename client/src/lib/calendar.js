import { validDate } from './workspaceState.js';

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

export function selectedCalendarDay(since, until) {
  return since === until ? validDate(since) : '';
}

// Calendar arithmetic uses UTC so DST and the browser's timezone cannot shift a day.
export function calendarWeeks(year, month, days = []) {
  const first = `${year}-${month}-01`;
  if (!validDate(first)) return [];
  const counts = new Map(days.map(row => [row.day, row.count]));
  const start = new Date(`${first}T12:00:00Z`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const cells = Array(start.getUTCDay()).fill(null);
  for (let day = 1; day <= end.getUTCDate(); day++) {
    const date = `${year}-${month}-${String(day).padStart(2, '0')}`;
    cells.push({ day, date, count: counts.get(date) || 0 });
  }
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}

export function calendarDayLabel(date) {
  return validDate(date) ? `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8))}, ${date.slice(0, 4)}` : '';
}

export function initialReviewRange({ since, until, year, month }, today = new Date()) {
  if (validDate(since) && validDate(until) && since <= until) return { since, until };
  if (year) {
    const first = `${year}-${month || '01'}-01`;
    if (validDate(first)) {
      const last = new Date(`${year}-${month || '12'}-01T12:00:00Z`);
      last.setUTCMonth(last.getUTCMonth() + 1, 0);
      return { since: first, until: last.toISOString().slice(0, 10) };
    }
  }
  const localDay = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const weekStart = new Date(today);
  weekStart.setDate(weekStart.getDate() - 6);
  return { since: localDay(weekStart), until: localDay(today) };
}
