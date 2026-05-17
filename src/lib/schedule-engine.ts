/**
 * Calendude Schedule Engine
 * Pure deterministic scheduling math — no LLM calls, no D1 queries, no external APIs.
 * Receives arrays of BusyWindow and BookingRequest, returns BookingResult.
 */

import type { BusyWindow, TimeSlot, BookingRequest, BookingResult } from "../types";

// ─── Constants ───
const BUSINESS_START_HOUR = 6;  // 06:00
const BUSINESS_END_HOUR = 22;   // 22:00
const MIN_SLOT_MINUTES = 15;
const MAX_SLOT_MINUTES = 240;
const DEFAULT_LOOKAHEAD_DAYS = 14;
const MAX_LOOKAHEAD_DAYS = 90;
const STEP_MINUTES = 30;

// ─── 1. mergeBusyWindows ───

/**
 * Merges overlapping busy windows. Returns a sorted, non-overlapping array.
 * Adjacent windows (end of one = start of another) are NOT merged.
 */
export function mergeBusyWindows(windows: BusyWindow[]): BusyWindow[] {
  if (windows.length === 0) return [];

  // Sort by start time
  const sorted = [...windows].sort((a, b) => a.start - b.start);

  const merged: BusyWindow[] = [sorted[0]];

  for (let i = 1; i < sorted.length; i++) {
    const current = merged[merged.length - 1];
    const next = sorted[i];

    if (next.start < current.end) {
      // Overlap — merge by extending end if needed
      current.end = Math.max(current.end, next.end);
    } else {
      // No overlap (next.start >= current.end) — push as new window
      merged.push({ start: next.start, end: next.end });
    }
  }

  return merged;
}

// ─── 2. isSlotFree ───

/**
 * Returns true if the slot does NOT overlap any busy window.
 * Boundary touches (end of slot === start of busy, or start of slot === end of busy) → free.
 */
export function isSlotFree(
  slotStart: Date,
  slotEnd: Date,
  busy: BusyWindow[]
): boolean {
  const startMs = slotStart.getTime();
  const endMs = slotEnd.getTime();

  for (const bw of busy) {
    // Overlap if: slotStart < busyEnd AND slotEnd > busyStart
    if (startMs < bw.end && endMs > bw.start) {
      return false;
    }
  }

  return true;
}

// ─── Helpers ───

/**
 * Parses "HH:MM" into { hours, minutes }.
 */
function parseTime(timeStr: string): { hours: number; minutes: number } {
  const [h, m] = timeStr.split(":").map(Number);
  return { hours: h, minutes: m };
}

/**
 * Checks if a slot is within business hours (06:00–22:00).
 */
function isWithinBusinessHours(start: Date, end: Date): boolean {
  const startMins = start.getHours() * 60 + start.getMinutes();
  const endMins = end.getHours() * 60 + end.getMinutes();
  const bizStart = BUSINESS_START_HOUR * 60;
  const bizEnd = BUSINESS_END_HOUR * 60;

  return startMins >= bizStart && endMins <= bizEnd;
}

/**
 * Gets the date-only Date (local midnight) for a given Date.
 */
function dateOnly(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * Creates a Date from a base date (date part only) and a time string "HH:MM".
 */
function dateAtTime(baseDate: Date, timeStr: string): Date {
  const { hours, minutes } = parseTime(timeStr);
  const d = new Date(baseDate);
  d.setHours(hours, minutes, 0, 0);
  return d;
}

/**
 * Adds days to a date (preserving time).
 */
function addDays(d: Date, days: number): Date {
  const result = new Date(d);
  result.setDate(result.getDate() + days);
  return result;
}

/**
 * Adds minutes to a date.
 */
function addMinutes(d: Date, minutes: number): Date {
  return new Date(d.getTime() + minutes * 60000);
}

/**
 * Clamp lookahead days to allowed range.
 */
function clampLookahead(days: number): number {
  return Math.min(Math.max(days, 1), MAX_LOOKAHEAD_DAYS);
}

/**
 * Converts Date to local minutes-from-midnight.
 */
function minutesFromMidnight(d: Date): number {
  return d.getHours() * 60 + d.getMinutes();
}

// ─── 3. findBestSlot ───

/**
 * Finds the best booking slot given a request and busy windows.
 *
 * Tiers:
 *   1. Same day, different times (every 30 min from 6am–10pm)
 *   2. Adjacent days (±2), same time
 *   3. Any free slot in lookahead window (default 14 days)
 */
export function findBestSlot(
  request: BookingRequest,
  busy: BusyWindow[],
  lookaheadDays?: number
): BookingResult {
  const { preferredDate, preferredTime, durationMinutes } = request;

  // Validate duration
  if (durationMinutes < MIN_SLOT_MINUTES) {
    return { success: false, reason: `Duration must be at least ${MIN_SLOT_MINUTES} minutes` };
  }
  if (durationMinutes > MAX_SLOT_MINUTES) {
    return { success: false, reason: `Duration cannot exceed ${MAX_SLOT_MINUTES} minutes` };
  }

  const lookahead = clampLookahead(lookaheadDays ?? DEFAULT_LOOKAHEAD_DAYS);
  const merged = mergeBusyWindows(busy);

  // Compute preferred slot
  const prefStart = dateAtTime(preferredDate, preferredTime);
  const prefEnd = addMinutes(prefStart, durationMinutes);

  // Check if preferred slot is valid and free
  if (isWithinBusinessHours(prefStart, prefEnd) && isSlotFree(prefStart, prefEnd, merged)) {
    return {
      success: true,
      slot: { start: prefStart, end: prefEnd },
    };
  }

  // Generate alternatives
  const alternatives: TimeSlot[] = [];

  // Tier 1: Same day, different times
  const dayStart = dateOnly(preferredDate);
  const dayEnd = new Date(dayStart);
  dayEnd.setHours(BUSINESS_END_HOUR, 0, 0, 0);

  for (
    let t = dayStart.getTime() + BUSINESS_START_HOUR * 3600000;
    t + durationMinutes * 60000 <= dayEnd.getTime();
    t += STEP_MINUTES * 60000
  ) {
    const altStart = new Date(t);
    const altEnd = addMinutes(altStart, durationMinutes);

    // Skip if this is the preferred slot (already checked)
    if (altStart.getTime() === prefStart.getTime()) continue;

    if (isSlotFree(altStart, altEnd, merged)) {
      alternatives.push({ start: altStart, end: altEnd });
    }
  }

  if (alternatives.length > 0) {
    // Sort by closeness to preferred time
    const prefMins = minutesFromMidnight(prefStart);
    alternatives.sort(
      (a, b) =>
        Math.abs(minutesFromMidnight(a.start) - prefMins) -
        Math.abs(minutesFromMidnight(b.start) - prefMins)
    );
    return {
      success: false,
      alternatives: alternatives.slice(0, 3),
      reason: "Preferred slot not available",
    };
  }

  // Tier 2: Adjacent days (±2), same time
  for (let offset = -2; offset <= 2; offset++) {
    if (offset === 0) continue; // skip preferred day

    const adjDate = addDays(dayStart, offset);
    const adjStart = dateAtTime(adjDate, preferredTime);
    const adjEnd = addMinutes(adjStart, durationMinutes);

    if (isWithinBusinessHours(adjStart, adjEnd) && isSlotFree(adjStart, adjEnd, merged)) {
      alternatives.push({ start: adjStart, end: adjEnd });
    }
  }

  if (alternatives.length > 0) {
    // Sort by day distance from preferred
    const prefDay = dayStart.getTime();
    alternatives.sort(
      (a, b) =>
        Math.abs(new Date(a.start).toDateString() === preferredDate.toDateString() ? 0 : dateOnly(a.start).getTime() - prefDay) -
        Math.abs(dateOnly(b.start).getTime() - prefDay)
    );
    return {
      success: false,
      alternatives: alternatives.slice(0, 3),
      reason: "Preferred slot not available",
    };
  }

  // Tier 3: Any free slot in lookahead window (beyond adjacent days)
  // Start scanning at preferredDay + 3 to skip preferred and adjacent days
  const lookaheadEnd = addDays(dayStart, lookahead);
  const tier3Start = addDays(dayStart, 3);
  // Clamp to not go past lookaheadEnd
  if (tier3Start.getTime() >= lookaheadEnd.getTime()) {
    return { success: false, reason: "No available slots in lookahead window" };
  }

  const tier3Slots = getNextFreeSlots(merged, durationMinutes, 3, tier3Start);

  // Ensure all returned slots are within lookahead window
  const filtered = tier3Slots.filter(s => s.start.getTime() < lookaheadEnd.getTime());

  if (filtered.length > 0) {
    return {
      success: false,
      alternatives: filtered.slice(0, 3),
      reason: "Preferred slot not available",
    };
  }

  return {
    success: false,
    reason: "No available slots in lookahead window",
  };
}

// ─── 4. getNextFreeSlots ───

/**
 * Returns the next N free slots of given duration.
 */
export function getNextFreeSlots(
  busy: BusyWindow[],
  durationMinutes: number,
  count: number = 3,
  startFrom?: Date
): TimeSlot[] {
  const merged = mergeBusyWindows(busy);

  // Clamp duration
  const dur = Math.min(Math.max(durationMinutes, MIN_SLOT_MINUTES), MAX_SLOT_MINUTES);

  // Start from the given date (or today), at 00:00
  const base = startFrom ? dateOnly(startFrom) : dateOnly(new Date());
  let scanDate = new Date(base);

  const slots: TimeSlot[] = [];
  const maxScanDays = MAX_LOOKAHEAD_DAYS;

  for (let dayOffset = 0; dayOffset < maxScanDays && slots.length < count; dayOffset++) {
    const dayStart = new Date(scanDate);
    dayStart.setHours(BUSINESS_START_HOUR, 0, 0, 0);
    const dayEnd = new Date(scanDate);
    dayEnd.setHours(BUSINESS_END_HOUR, 0, 0, 0);

    // If startFrom is today and we're past business hours, skip to tomorrow
    // But only for the first day
    if (dayOffset === 0 && startFrom && startFrom.getTime() > dayEnd.getTime()) {
      scanDate = addDays(scanDate, 1);
      continue;
    }

    // For the first day, adjust start to not be before startFrom
    let effectiveStart = dayStart;
    if (dayOffset === 0 && startFrom && startFrom.getTime() > dayStart.getTime()) {
      // Round up to next STEP_MINUTES boundary if needed
      const sf = startFrom.getTime();
      const aligned = Math.ceil(sf / (STEP_MINUTES * 60000)) * (STEP_MINUTES * 60000);
      effectiveStart = new Date(Math.max(aligned, dayStart.getTime()));
    }

    for (
      let t = effectiveStart.getTime();
      t + dur * 60000 <= dayEnd.getTime();
      t += STEP_MINUTES * 60000
    ) {
      if (slots.length >= count) break;

      const slotStart = new Date(t);
      const slotEnd = addMinutes(slotStart, dur);

      if (isSlotFree(slotStart, slotEnd, merged)) {
        slots.push({ start: slotStart, end: slotEnd });
      }
    }

    scanDate = addDays(scanDate, 1);
  }

  return slots;
}
