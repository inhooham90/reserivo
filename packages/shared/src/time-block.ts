import { z } from 'zod';
import { localDateSchema } from './availability';

/**
 * Time a team member is not taking appointments, inside a day they otherwise
 * work: stepping out for three hours, a long lunch, a doctor's visit. A whole
 * day off is an availability exception instead.
 *
 * A block is busy time to every booking path (the slot engine, a staff booking,
 * a move), and a block cannot be laid over open appointments. It never reaches
 * a client: the booking page only sees that the time is not offered.
 */
export const TIME_BLOCK_NOTE_MAX = 120;

export const createTimeBlockSchema = z
  .object({
    designerId: z.uuid(),
    startAt: z.iso.datetime(),
    endAt: z.iso.datetime(),
    /** Optional, staff-only ("Doctor", "Lunch"). Shown to the person and to managers. */
    note: z.string().trim().max(TIME_BLOCK_NOTE_MAX).optional(),
  })
  .refine((v) => new Date(v.endAt) > new Date(v.startAt), { message: 'The end must be after the start', path: ['endAt'] });
export type CreateTimeBlockInput = z.infer<typeof createTimeBlockSchema>;

export const timeBlocksQuerySchema = z.object({
  from: localDateSchema,
  to: localDateSchema,
});
export type TimeBlocksQuery = z.infer<typeof timeBlocksQuerySchema>;

export const timeBlockSchema = z.object({
  id: z.uuid(),
  designerId: z.uuid(),
  startAt: z.string(),
  endAt: z.string(),
  note: z.string().nullable(),
  createdAt: z.string(),
});
export type TimeBlock = z.infer<typeof timeBlockSchema>;
