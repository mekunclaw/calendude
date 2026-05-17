/**
 * Layer 6: Response Generation
 *
 * Template-first approach. Uses pre-written templates for common
 * ActionResults. Only calls LLM for nuanced/custom cases
 * (marked as TODO — not for this task).
 */

import type { ActionResult, TimeSlot } from '../types';

// ─── Helpers ───

function formatTime(date: Date): string {
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  const h12 = hours % 12 || 12;
  const mm = String(minutes).padStart(2, '0');
  return `${h12}:${mm} ${ampm}`;
}

function formatDate(date: Date): string {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);

  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === tomorrow.toDateString()) return 'Tomorrow';

  return `${days[date.getDay()]}, ${months[date.getMonth()]} ${date.getDate()}`;
}

function formatSlot(slot: TimeSlot): string {
  return `${formatDate(slot.start)} ${formatTime(slot.start)}–${formatTime(slot.end)}`;
}

function formatSlotList(slots: TimeSlot[]): string {
  if (slots.length === 0) return '';
  if (slots.length === 1) return formatSlot(slots[0]);
  if (slots.length === 2) return `${formatSlot(slots[0])} or ${formatSlot(slots[1])}`;

  const first = slots.slice(0, -1).map(s => formatSlot(s)).join(', ');
  const last = formatSlot(slots[slots.length - 1]);
  return `${first}, or ${last}`;
}

// ─── Templates ───

function templateBooked(slots: TimeSlot[], ownerName: string): string {
  const slot = slots?.[0];
  if (!slot) return `Confirmed! 📅 Meeting with ${ownerName} has been booked.`;

  return `Confirmed! 📅 ${formatSlot(slot)} with ${ownerName}. See you then!`;
}

function templateAlternatives(slots: TimeSlot[], ownerName: string): string {
  if (!slots || slots.length === 0) {
    return `${ownerName} is booked during that time. Try another day?`;
  }

  const slotList = formatSlotList(slots);
  return `${ownerName} isn't free at that exact time, but here are some options:\n${slotList}\n\nWhich works for you?`;
}

function templateConflict(ownerName: string): string {
  return `⚠️ ${ownerName} has a conflict at that time. Would you like me to suggest alternatives?`;
}

function templateCancelled(ownerName: string): string {
  return `✅ Cancelled! The meeting with ${ownerName} has been removed from the calendar.`;
}

function templateAvailability(slots: TimeSlot[], ownerName: string): string {
  if (!slots || slots.length === 0) {
    return `${ownerName} has no available slots in that window. Try a different day or time range?`;
  }

  return `${ownerName} is available:\n${formatSlotList(slots)}\n\nWant to book one of these?`;
}

function templateEscalated(ownerName: string): string {
  return `I've sent your request to ${ownerName} for approval. You'll get a confirmation once they respond.`;
}

function templateError(): string {
  return `⚠️ Something went wrong on my end. Please try again in a moment.`;
}

// ─── Rejection ───
function templateRejected(): string {
  return `I can only help with scheduling. Try: "Are you free Tuesday?"`;
}

// ─── Main Export ───

/**
 * Generate a human-facing response based on the action result.
 *
 * Uses templates for all standard cases. For nuanced responses,
 * an LLM call could be added here (TODO).
 */
export function generateResponse(
  actionResult: ActionResult,
  ownerName: string,
  _clientName: string,
): string {
  const { type, slots } = actionResult;

  // TODO: For nuanced/custom responses, call LLM with context:
  // const nuanceResponse = await callLLMForResponse(actionResult, ownerName, clientName);
  // Only do this when template doesn't cover the case well.

  switch (type) {
    case 'booked':
      return templateBooked(slots ?? [], ownerName);

    case 'alternatives':
      return templateAlternatives(slots ?? [], ownerName);

    case 'conflict':
      return templateConflict(ownerName);

    case 'cancelled':
      return templateCancelled(ownerName);

    case 'availability':
      return templateAvailability(slots ?? [], ownerName);

    case 'escalated':
      return templateEscalated(ownerName);

    case 'error':
      return templateError();

    default:
      return templateRejected();
  }
}
