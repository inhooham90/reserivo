import { z } from 'zod';
import { localeSchema } from './locale';

/**
 * Mona, the in-app assistant for the people who run a business. Phase 1 is
 * read-only: she answers questions about the schedule, clients, services,
 * hours and team by calling the same services the app's own pages use, under
 * the asking person's own access. Writes (with an in-app Confirm) come later.
 */

export const ASSISTANT_MESSAGE_MAX = 4000;

export const assistantChatSchema = z.object({
  /** Omit to start a new conversation. */
  conversationId: z.uuid().optional(),
  message: z.string().trim().min(1).max(ASSISTANT_MESSAGE_MAX),
  /** The app's language, so she answers in it when the message alone doesn't say. */
  locale: localeSchema.optional(),
});
export type AssistantChatInput = z.infer<typeof assistantChatSchema>;

/** Why Mona is unavailable, when she is. */
export const assistantUnavailableSchema = z.enum([
  /** No API key, or switched off in config. */
  'OFF',
  /** This business has used its monthly allowance. */
  'CAP_REACHED',
]);
export type AssistantUnavailable = z.infer<typeof assistantUnavailableSchema>;

export const assistantStatusSchema = z.object({
  available: z.boolean(),
  reason: assistantUnavailableSchema.nullable(),
});
export type AssistantStatus = z.infer<typeof assistantStatusSchema>;

/**
 * What the chat stream sends, one JSON object per Server-Sent Event. Tool
 * calls are announced by name only, so the panel can say what she is looking
 * at; their inputs and results never leave the server.
 */
export const assistantStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('conversation'), conversationId: z.string() }),
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('tool'), name: z.string() }),
  z.object({ type: z.literal('done') }),
  z.object({
    type: z.literal('error'),
    /** UNAVAILABLE carries a reason; the rest are a generic failure or a declined request. */
    code: z.enum(['UNAVAILABLE', 'DECLINED', 'FAILED']),
    reason: assistantUnavailableSchema.optional(),
  }),
]);
export type AssistantStreamEvent = z.infer<typeof assistantStreamEventSchema>;
