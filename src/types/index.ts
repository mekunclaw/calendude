// Calendude — Shared Types
// All domain types used across modules

// ─── User ───
export interface User {
  id: string;
  line_user_id: string;
  display_name: string | null;
  approval_mode: 'auto' | 'confirm' | 'strict';
  timezone: string;
  created_at: number;
  updated_at: number;
}

// ─── Calendar Accounts ───
export type CalendarProvider = 'google' | 'microsoft';

export interface CalendarAccount {
  id: string;
  user_id: string;
  provider: CalendarProvider;
  email: string;
  access_token: string;
  refresh_token: string | null;
  token_expires_at: number | null;
  calendar_id: string;
  is_active: number;
  last_synced_at: number | null;
  created_at: number;
}

// ─── Events ───
export interface SyncedEvent {
  id: string;
  account_id: string;
  provider_event_id: string;
  title: string | null;
  start_time: number;  // Unix ms
  end_time: number;    // Unix ms
  is_busy: number;
  synced_at: number;
}

export interface BusyWindow {
  start: number;
  end: number;
}

export interface TimeSlot {
  start: Date;
  end: Date;
}

// ─── Conversations ───
export type ConversationStatus = 'active' | 'booked' | 'cancelled' | 'expired';

export interface Conversation {
  id: string;
  user_id: string;
  client_line_id: string;
  status: ConversationStatus;
  proposed_slot_start: number | null;
  proposed_slot_end: number | null;
  created_at: number;
  updated_at: number;
}

// ─── Messages ───
export type MessageSender = 'client' | 'bot' | 'owner';

export interface Message {
  id: string;
  conversation_id: string;
  sender: MessageSender;
  content: string;
  intent: string | null;
  extracted_params: string | null;
  created_at: number;
}

// ─── Pending Approvals ───
export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired';

export interface PendingApproval {
  id: string;
  user_id: string;
  conversation_id: string;
  client_line_id: string;
  client_display_name: string | null;
  proposed_start: number;
  proposed_end: number;
  summary: string | null;
  status: ApprovalStatus;
  created_at: number;
  resolved_at: number | null;
}

// ─── LLM Intent ───
export const ALLOWED_INTENTS = [
  'book',
  'cancel',
  'check_availability',
  'confirm_slot',
  'decline_all',
  'list_bookings',
  'help',
  'rejected',
] as const;

export type AllowedIntent = (typeof ALLOWED_INTENTS)[number];

export interface IntentParams {
  day: string | null;
  time: string | null;
  duration_minutes: number | null;
  week: string | null;
  date: string | null;
}

export interface ExtractedIntent {
  intent: AllowedIntent;
  confidence: number;
  params: IntentParams;
  response_hint: string | null;
}

// ─── Schedule Engine ───
export interface BookingRequest {
  userId: string;
  preferredDate: Date;
  preferredTime: string;   // 'HH:MM'
  durationMinutes: number;
}

export interface BookingResult {
  success: boolean;
  slot?: TimeSlot;
  alternatives?: TimeSlot[];
  reason?: string;
}

// ─── Action Result (Layer 5 output) ───
export type ActionType = 'booked' | 'alternatives' | 'conflict' | 'cancelled' | 'availability' | 'escalated' | 'error';

export interface ActionResult {
  type: ActionType;
  message: string;
  slots?: TimeSlot[];
  approvalId?: string;
}

// ─── Guardrail Log ───
export type GuardrailTrigger = 'classification' | 'injection' | 'validation' | 'output_sanitize';

export interface GuardrailLog {
  id: string;
  user_id: string;
  client_line_id: string | null;
  layer: number;
  trigger_type: GuardrailTrigger;
  original_message: string | null;
  action_taken: string;
  created_at: number;
}

// ─── Line Webhook ───
export interface LineWebhookEvent {
  type: 'message';
  message: {
    type: 'text';
    id: string;
    text: string;
  };
  source: {
    userId: string;
    type: 'user';
  };
  replyToken: string;
  timestamp: number;
}

export interface LineWebhookBody {
  destination: string;
  events: LineWebhookEvent[];
}

// ─── Env Bindings ───
export interface Env {
  DB: D1Database;
  OLLAMA_API_KEY: string;
  OLLAMA_ENDPOINT: string;
  LINE_CHANNEL_ACCESS_TOKEN: string;
  LINE_CHANNEL_SECRET: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_REDIRECT_URI: string;
  MICROSOFT_CLIENT_ID: string;
  MICROSOFT_CLIENT_SECRET: string;
  MICROSOFT_REDIRECT_URI: string;
}
