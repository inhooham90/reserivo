import { z } from 'zod';
import { localeSchema } from './locale';

/**
 * Mona, the in-app assistant for the people who run a business. Phase 1 is
 * read-only: she answers questions about the schedule, clients, services,
 * hours and team by calling the same services the app's own pages use, under
 * the asking person's own access. Writes (with an in-app Confirm) come later.
 */

/**
 * Limits that keep Mona's spend on the business, whatever anyone types. A
 * real question is a sentence or two; the monthly cap per business
 * (MONA_MONTHLY_CAP_USD) is the outer bound, and these stop one person, or one
 * endless conversation, from using it all.
 */
export const ASSISTANT_MESSAGE_MAX = 2000;
/** Messages one person may send per business per UTC day. */
export const ASSISTANT_DAILY_MESSAGES = 100;
/** Questions in one conversation before she asks for a new one; the whole history is resent every turn. */
export const ASSISTANT_CHAT_TURNS = 30;
/**
 * Days a conversation is kept after its last message. The panel cannot reopen
 * an old conversation, so keeping one longer serves nobody; the privacy policy
 * states this number.
 */
export const ASSISTANT_RETENTION_DAYS = 30;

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
  /** The same, for a business on a free account (FREE_MONA_CAP_USD). */
  'FREE_CAP_REACHED',
  /** This person has sent ASSISTANT_DAILY_MESSAGES today. */
  'DAILY_LIMIT',
]);
export type AssistantUnavailable = z.infer<typeof assistantUnavailableSchema>;

export const assistantStatusSchema = z.object({
  available: z.boolean(),
  reason: assistantUnavailableSchema.nullable(),
});
export type AssistantStatus = z.infer<typeof assistantStatusSchema>;

/**
 * The person's answer to a proposal Mona made. Nothing travels with it but
 * yes or no: what gets done is the proposal the server stored, so a client
 * cannot change the action between seeing the card and confirming it.
 */
export const assistantConfirmSchema = z.object({
  conversationId: z.uuid(),
  approve: z.boolean(),
  locale: localeSchema.optional(),
});
export type AssistantConfirmInput = z.infer<typeof assistantConfirmSchema>;

/** Changes Mona can propose. Each needs a confirmation in the panel before it runs. */
export const ASSISTANT_ACTIONS = [
  'book_appointment',
  'update_appointment',
  'update_business',
  'set_business_hours',
  'add_business_closure',
  'set_team_member_hours',
  'add_time_off',
  'block_time',
  'remove_time_block',
  'add_services',
  'update_service',
  'update_profile',
] as const;
export type AssistantAction = (typeof ASSISTANT_ACTIONS)[number];

/**
 * One value on a confirmation card, typed so the browser can format it in
 * the person's language: the server never sends a formatted date or price.
 */
const weeklyRule = z.object({ weekday: z.number().int(), startMinutes: z.number().int(), endMinutes: z.number().int() });
export const previewValueSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('text'), v: z.string() }),
  /** An instant, shown in the business's time zone. */
  z.object({ t: z.literal('when'), iso: z.string(), tz: z.string() }),
  z.object({ t: z.literal('date'), v: z.string() }),
  /** Local minutes from midnight; null for closed all day. */
  z.object({ t: z.literal('hours'), start: z.number().int().nullable(), end: z.number().int().nullable() }),
  z.object({ t: z.literal('weekly'), rules: z.array(weeklyRule) }),
  z.object({ t: z.literal('money'), cents: z.number().int() }),
  z.object({ t: z.literal('duration'), min: z.number().int() }),
  z.object({ t: z.literal('status'), v: z.string() }),
  z.object({ t: z.literal('payment'), v: z.string() }),
  z.object({ t: z.literal('yesNo'), v: z.boolean() }),
  z.object({
    t: z.literal('services'),
    v: z.array(z.object({ name: z.string(), cents: z.number().int(), min: z.number().int() })),
  }),
]);
export type PreviewValue = z.infer<typeof previewValueSchema>;

export const ASSISTANT_PREVIEW_NOTICES = [
  /** The client gets the usual booked/moved/canceled email. */
  'clientEmailed',
  /** The time is not one the schedule would offer (closed, taken, or off the grid); staff may still book it. */
  'notAnOpenTime',
  /** Replacing the weekly hours: days not listed become closed. */
  'replacesWeek',
  /** A change to the menu item's own text or settings: every team member who offers it gets it. */
  'everyonesCopy',
  /** Days off or a closure over days that already have bookings: those stay booked until someone moves or cancels them. */
  'bookedStay',
] as const;

export const actionPreviewSchema = z.object({
  action: z.enum(ASSISTANT_ACTIONS),
  fields: z.array(z.object({ key: z.string(), value: previewValueSchema })),
  notices: z.array(z.enum(ASSISTANT_PREVIEW_NOTICES)),
});
export type ActionPreview = z.infer<typeof actionPreviewSchema>;

/**
 * What the chat stream sends, one JSON object per Server-Sent Event. Tool
 * calls are announced by name only, so the panel can say what she is looking
 * at; their inputs and results never leave the server.
 */
export const assistantStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('conversation'), conversationId: z.string() }),
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('tool'), name: z.string() }),
  /** She proposes changes and the turn pauses until the person confirms or cancels. */
  z.object({ type: z.literal('confirm'), actions: z.array(actionPreviewSchema) }),
  /** Confirmed changes were made: refetch whatever is on screen. */
  z.object({ type: z.literal('changed') }),
  z.object({ type: z.literal('done') }),
  z.object({
    type: z.literal('error'),
    /**
     * UNAVAILABLE carries a reason. CHAT_FULL: this conversation reached
     * ASSISTANT_CHAT_TURNS, start a new one. The rest are a declined request or
     * a generic failure.
     */
    code: z.enum(['UNAVAILABLE', 'CHAT_FULL', 'DECLINED', 'FAILED']),
    reason: assistantUnavailableSchema.optional(),
  }),
]);
export type AssistantStreamEvent = z.infer<typeof assistantStreamEventSchema>;
