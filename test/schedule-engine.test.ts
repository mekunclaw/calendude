import { describe, it, expect } from "vitest";
import {
  mergeBusyWindows,
  isSlotFree,
  findBestSlot,
  getNextFreeSlots,
} from "../src/lib/schedule-engine";
import type { BusyWindow, BookingRequest, TimeSlot } from "../src/types";

// Helper: create a Date from date + "HH:MM" in local time
function makeDate(dateStr: string, timeStr: string): Date {
  const d = new Date(dateStr + "T" + timeStr + ":00");
  return d;
}

// Helper: create a busy window from two "YYYY-MM-DD HH:MM" strings
function bw(start: string, end: string): BusyWindow {
  return {
    start: new Date(start).getTime(),
    end: new Date(end).getTime(),
  };
}

// Helper: create a TimeSlot from two Dates
function slot(start: Date, end: Date): TimeSlot {
  return { start, end };
}

// ================================================================
// mergeBusyWindows
// ================================================================
describe("mergeBusyWindows", () => {
  it("returns empty array for empty input", () => {
    expect(mergeBusyWindows([])).toEqual([]);
  });

  it("returns single window unchanged", () => {
    const windows: BusyWindow[] = [
      { start: 100, end: 200 },
    ];
    expect(mergeBusyWindows(windows)).toEqual([{ start: 100, end: 200 }]);
  });

  it("merges two overlapping windows", () => {
    const windows: BusyWindow[] = [
      { start: 100, end: 200 },
      { start: 150, end: 300 },
    ];
    expect(mergeBusyWindows(windows)).toEqual([{ start: 100, end: 300 }]);
  });

  it("merges when one window is fully inside another", () => {
    const windows: BusyWindow[] = [
      { start: 100, end: 500 },
      { start: 200, end: 300 },
    ];
    expect(mergeBusyWindows(windows)).toEqual([{ start: 100, end: 500 }]);
  });

  it("does not merge adjacent (touching but not overlapping) windows", () => {
    const windows: BusyWindow[] = [
      { start: 100, end: 200 },
      { start: 200, end: 300 }, // starts exactly where first ends
    ];
    expect(mergeBusyWindows(windows)).toEqual([
      { start: 100, end: 200 },
      { start: 200, end: 300 },
    ]);
  });

  it("keeps disjoint windows separate and sorted", () => {
    const windows: BusyWindow[] = [
      { start: 300, end: 400 },
      { start: 100, end: 200 },
    ];
    expect(mergeBusyWindows(windows)).toEqual([
      { start: 100, end: 200 },
      { start: 300, end: 400 },
    ]);
  });

  it("merges chain of overlapping windows", () => {
    const windows: BusyWindow[] = [
      { start: 100, end: 250 },
      { start: 200, end: 400 },
      { start: 350, end: 600 },
    ];
    expect(mergeBusyWindows(windows)).toEqual([{ start: 100, end: 600 }]);
  });

  it("handles mix of overlapping and disjoint windows", () => {
    const windows: BusyWindow[] = [
      { start: 100, end: 200 },
      { start: 150, end: 300 },
      { start: 500, end: 600 },
      { start: 700, end: 800 },
    ];
    expect(mergeBusyWindows(windows)).toEqual([
      { start: 100, end: 300 },
      { start: 500, end: 600 },
      { start: 700, end: 800 },
    ]);
  });

  it("handles multiple windows with same start/end", () => {
    const windows: BusyWindow[] = [
      { start: 100, end: 200 },
      { start: 100, end: 200 },
    ];
    expect(mergeBusyWindows(windows)).toEqual([{ start: 100, end: 200 }]);
  });
});

// ================================================================
// isSlotFree
// ================================================================
describe("isSlotFree", () => {
  it("returns true when no busy windows", () => {
    const busy: BusyWindow[] = [];
    const start = new Date("2026-06-01T10:00:00");
    const end = new Date("2026-06-01T11:00:00");
    expect(isSlotFree(start, end, busy)).toBe(true);
  });

  it("returns true when slot is completely free between busy windows", () => {
    const busy: BusyWindow[] = [
      bw("2026-06-01 08:00", "2026-06-01 09:00"),
      bw("2026-06-01 11:00", "2026-06-01 12:00"),
    ];
    const start = new Date("2026-06-01T09:30:00");
    const end = new Date("2026-06-01T10:30:00");
    expect(isSlotFree(start, end, busy)).toBe(true);
  });

  it("returns false when slot exactly matches a busy window", () => {
    const busy: BusyWindow[] = [
      bw("2026-06-01 10:00", "2026-06-01 11:00"),
    ];
    const start = new Date("2026-06-01T10:00:00");
    const end = new Date("2026-06-01T11:00:00");
    expect(isSlotFree(start, end, busy)).toBe(false);
  });

  it("returns false when slot is completely inside a busy window", () => {
    const busy: BusyWindow[] = [
      bw("2026-06-01 09:00", "2026-06-01 12:00"),
    ];
    const start = new Date("2026-06-01T10:00:00");
    const end = new Date("2026-06-01T11:00:00");
    expect(isSlotFree(start, end, busy)).toBe(false);
  });

  it("returns false when slot partially overlaps busy window (front)", () => {
    const busy: BusyWindow[] = [
      bw("2026-06-01 09:00", "2026-06-01 10:30"),
    ];
    const start = new Date("2026-06-01T10:00:00");
    const end = new Date("2026-06-01T11:00:00");
    expect(isSlotFree(start, end, busy)).toBe(false);
  });

  it("returns false when slot partially overlaps busy window (back)", () => {
    const busy: BusyWindow[] = [
      bw("2026-06-01 10:30", "2026-06-01 12:00"),
    ];
    const start = new Date("2026-06-01T10:00:00");
    const end = new Date("2026-06-01T11:00:00");
    expect(isSlotFree(start, end, busy)).toBe(false);
  });

  it("returns false when slot spans across a busy window", () => {
    const busy: BusyWindow[] = [
      bw("2026-06-01 10:30", "2026-06-01 11:00"),
    ];
    const start = new Date("2026-06-01T10:00:00");
    const end = new Date("2026-06-01T12:00:00");
    expect(isSlotFree(start, end, busy)).toBe(false);
  });

  it("returns true when slot end equals busy start (boundary, touching)", () => {
    const busy: BusyWindow[] = [
      bw("2026-06-01 10:00", "2026-06-01 11:00"),
    ];
    const start = new Date("2026-06-01T09:00:00");
    const end = new Date("2026-06-01T10:00:00"); // ends exactly when busy starts
    expect(isSlotFree(start, end, busy)).toBe(true);
  });

  it("returns true when slot start equals busy end (boundary, touching)", () => {
    const busy: BusyWindow[] = [
      bw("2026-06-01 09:00", "2026-06-01 10:00"),
    ];
    const start = new Date("2026-06-01T10:00:00"); // starts exactly when busy ends
    const end = new Date("2026-06-01T11:00:00");
    expect(isSlotFree(start, end, busy)).toBe(true);
  });
});

// ================================================================
// findBestSlot
// ================================================================
describe("findBestSlot", () => {
  const userId = "user-1";

  it("returns success when preferred slot is free", () => {
    const busy: BusyWindow[] = [];
    const request: BookingRequest = {
      userId,
      preferredDate: new Date("2026-06-01T00:00:00"),
      preferredTime: "10:00",
      durationMinutes: 60,
    };
    const result = findBestSlot(request, busy);
    expect(result.success).toBe(true);
    expect(result.slot).toBeDefined();
    expect(result.slot!.start).toEqual(new Date("2026-06-01T10:00:00"));
    expect(result.slot!.end).toEqual(new Date("2026-06-01T11:00:00"));
    expect(result.alternatives).toBeUndefined();
    expect(result.reason).toBeUndefined();
  });

  it("returns alternatives — Tier 1: same day, different times — when preferred slot is busy", () => {
    const busy: BusyWindow[] = [
      bw("2026-06-01 10:00", "2026-06-01 11:00"),
    ];
    const request: BookingRequest = {
      userId,
      preferredDate: new Date("2026-06-01T00:00:00"),
      preferredTime: "10:00",
      durationMinutes: 60,
    };
    const result = findBestSlot(request, busy);
    expect(result.success).toBe(false);
    expect(result.slot).toBeUndefined();
    expect(result.alternatives).toBeDefined();
    expect(result.alternatives!.length).toBeGreaterThan(0);
    // All alternatives should be on the same day
    for (const alt of result.alternatives!) {
      expect(alt.start.toISOString().slice(0, 10)).toBe("2026-06-01");
      // Should not overlap the busy window
      const altMs = alt.start.getTime();
      const busyMs = busy[0].start;
      expect(altMs >= busy[0].end || alt.end.getTime() <= busy[0].start).toBe(
        true
      );
    }
    expect(result.reason).toBe("Preferred slot not available");
  });

  it("returns alternatives — Tier 2: adjacent days when same day is fully booked", () => {
    // Block entire day on June 1
    const busy: BusyWindow[] = [
      bw("2026-06-01 06:00", "2026-06-01 22:00"),
    ];
    const request: BookingRequest = {
      userId,
      preferredDate: new Date("2026-06-01T00:00:00"),
      preferredTime: "10:00",
      durationMinutes: 60,
    };
    const result = findBestSlot(request, busy);
    expect(result.success).toBe(false);
    expect(result.alternatives).toBeDefined();
    expect(result.alternatives!.length).toBeGreaterThan(0);
    // Alternatives should be on adjacent days (±2 days), same time
    for (const alt of result.alternatives!) {
      const day = alt.start.toISOString().slice(0, 10);
      expect(["2026-05-30", "2026-05-31", "2026-06-02", "2026-06-03"]).toContain(
        day
      );
      // Should be at preferred time "10:00"
      expect(alt.start.getHours()).toBe(10);
      expect(alt.start.getMinutes()).toBe(0);
    }
  });

  it("returns alternatives — Tier 3: any free slot in lookahead when adjacent days are also booked", () => {
    // Block June 1 and all adjacent days around preferred time
    const busy: BusyWindow[] = [
      bw("2026-06-01 06:00", "2026-06-01 22:00"),
      bw("2026-05-30 10:00", "2026-05-30 11:00"),
      bw("2026-05-31 10:00", "2026-05-31 11:00"),
      bw("2026-06-02 10:00", "2026-06-02 11:00"),
      bw("2026-06-03 10:00", "2026-06-03 11:00"),
    ];
    const request: BookingRequest = {
      userId,
      preferredDate: new Date("2026-06-01T00:00:00"),
      preferredTime: "10:00",
      durationMinutes: 60,
    };
    const result = findBestSlot(request, busy);
    expect(result.success).toBe(false);
    expect(result.alternatives).toBeDefined();
    expect(result.alternatives!.length).toBeGreaterThan(0);
  });

  it("returns failure with reason when fully booked", () => {
    // Block the entire lookahead window (14 days default)
    const busy: BusyWindow[] = [
      bw("2026-05-25 06:00", "2026-06-10 22:00"),
    ];
    const request: BookingRequest = {
      userId,
      preferredDate: new Date("2026-06-01T00:00:00"),
      preferredTime: "10:00",
      durationMinutes: 60,
    };
    const result = findBestSlot(request, busy, 7); // 7 day lookahead
    expect(result.success).toBe(false);
    expect(result.alternatives).toBeUndefined();
    expect(result.reason).toBe("No available slots in lookahead window");
  });

  it("respects business hours (only suggests slots between 06:00–22:00)", () => {
    const busy: BusyWindow[] = [];
    const request: BookingRequest = {
      userId,
      preferredDate: new Date("2026-06-01T00:00:00"),
      preferredTime: "05:00", // before business hours
      durationMinutes: 60,
    };
    const result = findBestSlot(request, busy);
    // 05:00 is outside business hours, should fail or suggest next available
    // The preferred slot is invalid (05:00-06:00 overlaps 06:00 boundary) — 
    // it crosses into business hours. Let me reconsider: 05:00-06:00 is before
    // business hours. Should this be treated as "not available" or should it 
    // find alternatives?
    // I'll have the engine return false with alternatives since 5am start is invalid
    expect(result.success).toBe(false);
    if (result.alternatives) {
      for (const alt of result.alternatives!) {
        expect(alt.start.getHours()).toBeGreaterThanOrEqual(6);
        expect(alt.end.getHours()).toBeLessThanOrEqual(22);
      }
    }
  });

  it("respects maximum slot duration (240 minutes)", () => {
    const busy: BusyWindow[] = [];
    const request: BookingRequest = {
      userId,
      preferredDate: new Date("2026-06-01T00:00:00"),
      preferredTime: "10:00",
      durationMinutes: 300, // exceeds max
    };
    const result = findBestSlot(request, busy);
    expect(result.success).toBe(false);
    expect(result.reason).toContain("exceed");
  });

  it("respects minimum slot duration (15 minutes)", () => {
    const busy: BusyWindow[] = [];
    const request: BookingRequest = {
      userId,
      preferredDate: new Date("2026-06-01T00:00:00"),
      preferredTime: "10:00",
      durationMinutes: 5, // below minimum
    };
    const result = findBestSlot(request, busy);
    expect(result.success).toBe(false);
    expect(result.reason).toContain("at least");
  });
});

// ================================================================
// getNextFreeSlots
// ================================================================
describe("getNextFreeSlots", () => {
  it("returns N free slots from the given start date", () => {
    const busy: BusyWindow[] = [];
    const startFrom = new Date("2026-06-01T00:00:00");
    const slots = getNextFreeSlots(busy, 60, 3, startFrom);
    expect(slots.length).toBe(3);
    // First slot should be at 06:00 on the start date
    expect(slots[0].start).toEqual(new Date("2026-06-01T06:00:00"));
    expect(slots[0].end).toEqual(new Date("2026-06-01T07:00:00"));
    // All should be within business hours
    for (const s of slots) {
      expect(s.start.getHours()).toBeGreaterThanOrEqual(6);
      expect(s.end.getHours()).toBeLessThanOrEqual(22);
    }
  });

  it("returns fewer slots when only limited availability exists", () => {
    // Leave only one slot free on June 1 at 10:00-11:00, block everything else for 90 days
    const busy: BusyWindow[] = [
      bw("2026-06-01 06:00", "2026-06-01 10:00"),
      bw("2026-06-01 11:00", "2026-06-01 22:00"),
      bw("2026-06-02 06:00", "2026-09-01 22:00"), // block all future days
    ];
    const startFrom = new Date("2026-06-01T00:00:00");
    const slots = getNextFreeSlots(busy, 60, 3, startFrom);
    expect(slots.length).toBe(1);
    expect(slots[0].start).toEqual(new Date("2026-06-01T10:00:00"));
    expect(slots[0].end).toEqual(new Date("2026-06-01T11:00:00"));
  });

  it("returns empty array when no slots available", () => {
    const busy: BusyWindow[] = [
      bw("2026-06-01 06:00", "2026-09-01 22:00"), // block entire 90-day scan window
    ];
    const startFrom = new Date("2026-06-01T00:00:00");
    const slots = getNextFreeSlots(busy, 60, 3, startFrom);
    expect(slots.length).toBe(0);
  });

  it("skips slots that can't fit the requested duration", () => {
    // Leave a 15-minute gap (not enough for 60-min request)
    const busy: BusyWindow[] = [
      bw("2026-06-01 06:00", "2026-06-01 10:00"),
      bw("2026-06-01 10:15", "2026-06-01 22:00"),
    ];
    const startFrom = new Date("2026-06-01T00:00:00");
    const slots = getNextFreeSlots(busy, 60, 3, startFrom);
    // The 15-min gap should be skipped
    for (const s of slots) {
      const duration = (s.end.getTime() - s.start.getTime()) / 60000;
      expect(duration).toBe(60);
    }
  });

  it("defaults count to 3 and startFrom to today", () => {
    const busy: BusyWindow[] = [];
    const slots = getNextFreeSlots(busy, 60);
    expect(slots.length).toBe(3);
    // Should start from today or later
    const now = new Date();
    for (const s of slots) {
      expect(s.start.getTime()).toBeGreaterThanOrEqual(
        new Date(now.toDateString()).getTime()
      );
    }
  });

  it("handles duration at the minimum (15 min)", () => {
    const busy: BusyWindow[] = [];
    const startFrom = new Date("2026-06-01T00:00:00");
    const slots = getNextFreeSlots(busy, 15, 2, startFrom);
    expect(slots.length).toBe(2);
    expect(slots[0].start).toEqual(new Date("2026-06-01T06:00:00"));
    expect(slots[0].end).toEqual(new Date("2026-06-01T06:15:00"));
  });

  it("handles duration at the maximum (240 min)", () => {
    const busy: BusyWindow[] = [];
    const startFrom = new Date("2026-06-01T00:00:00");
    const slots = getNextFreeSlots(busy, 240, 2, startFrom);
    expect(slots.length).toBe(2);
    // 06:00-10:00, then 10:00-14:00, etc.
    expect(slots[0].start).toEqual(new Date("2026-06-01T06:00:00"));
    expect(slots[0].end).toEqual(new Date("2026-06-01T10:00:00"));
  });
});
