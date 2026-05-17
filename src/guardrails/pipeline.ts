/**
 * Guardrail Harness Pipeline
 *
 * Runs the full 7-layer safety system on an incoming message:
 *   L1: Classify — is this scheduling-related?
 *   L2: Sanitize — strip injections, normalize
 *   L3: LLM — extract structured intent (mock for now)
 *   L4: Validate — enforce schema + business bounds
 *   (L5: Action — deterministic mutations, out of scope)
 *   L6: Response — template-based response generation
 *   L7: Output Sanitize — final output safety check
 */

import type { Env, ExtractedIntent, ActionResult } from '../types';
export type { ExtractedIntent } from '../types';

import { isAllowedIntent, rejectionMessage } from './classifier';
import { sanitizeInput } from './sanitizer';
import { extractIntent } from './llm-client';
import { validateIntent } from './validator';
import { generateResponse } from './response';
import { sanitizeOutput } from './output-sanitizer';

export interface PipelineResult {
  extractedIntent: ExtractedIntent;
  blocked: boolean;
  response: string;
}

/**
 * Process an incoming message through all guardrail layers.
 *
 * L5 (deterministic mutations) is out of scope — this function
 * stops after intent extraction. The caller is responsible for
 * running L5 and passing the ActionResult to L6.
 *
 * If you have an ActionResult from L5, use processMessageWithResult
 * instead.
 */
export async function processMessage(
  env: Env,
  message: string,
  ownerName: string,
  _clientName: string,
  _clientLineId: string,
): Promise<PipelineResult> {
  // ─── L1: Classification ───
  if (!isAllowedIntent(message)) {
    return {
      extractedIntent: {
        intent: 'rejected',
        confidence: 0,
        params: { day: null, time: null, duration_minutes: null, week: null, date: null },
        response_hint: null,
      },
      blocked: false, // not blocked, just rejected — user gets help message
      response: sanitizeOutput(rejectionMessage(ownerName)),
    };
  }

  // ─── L2: Sanitization ───
  const sanitized = sanitizeInput(message);
  if (sanitized.blocked) {
    return {
      extractedIntent: {
        intent: 'rejected',
        confidence: 0,
        params: { day: null, time: null, duration_minutes: null, week: null, date: null },
        response_hint: null,
      },
      blocked: true,
      response: sanitizeOutput(rejectionMessage(ownerName)),
    };
  }

  // ─── L3: LLM Extraction ───
  const rawIntent = await extractIntent(env, sanitized.clean, ownerName);

  // ─── L4: Validation ───
  const validatedIntent = validateIntent(rawIntent);

  // If intent was rejected or validation failed
  if (validatedIntent.intent === 'rejected') {
    return {
      extractedIntent: validatedIntent,
      blocked: false,
      response: sanitizeOutput(rejectionMessage(ownerName)),
    };
  }

  // At this point, validatedIntent is clean and ready for L5 (action).
  // L5 is out of scope — caller runs it and passes ActionResult to L6.
  //
  // For now, return the extracted intent without a final response.
  // The caller should call processActionResult() with the L5 result.
  return {
    extractedIntent: validatedIntent,
    blocked: false,
    response: '', // caller fills in after L5
  };
}

/**
 * Complete the pipeline after L5 has produced an ActionResult.
 * Runs L6 (response generation) → L7 (output sanitization).
 */
export function processActionResult(
  actionResult: ActionResult,
  ownerName: string,
  clientName: string,
): string {
  // ─── L6: Response Generation ───
  const rawResponse = generateResponse(actionResult, ownerName, clientName);

  // ─── L7: Output Sanitization ───
  return sanitizeOutput(rawResponse);
}
