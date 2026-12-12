import type Anthropic from '@anthropic-ai/sdk';
import { BadRequestException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  type ActionPreview,
  ASSISTANT_ACTIONS,
  type AssistantAction,
  addDays,
  BLOCKING_STATUSES,
  createAvailabilityExceptionSchema,
  createTimeBlockSchema,
  daysBetween,
  createServicesInputSchema,
  localDateSchema,
  localToUtc,
  paymentMethodSchema,
  utcToLocal,
  type PreviewValue,
  replaceAvailabilityRulesSchema,
  staffBookAppointmentSchema,
  updateAppointmentSchema,
  updateMemberSchema,
  updateSalonSchema,
  updateServiceSchema,
  usStateSchema,
} from '@reserivo/shared';
import { z } from 'zod';
import { AppointmentsService } from '../appointments/appointments.service.js';
import { TimeBlocksService } from '../appointments/time-blocks.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { AvailabilityService } from '../availability/availability.service.js';
import { MembersService } from '../members/members.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SalonHoursService } from '../salon-hours/salon-hours.service.js';
import { SalonsService } from '../salons/salons.service.js';
import { ServicesService } from '../services/services.service.js';
import { visibleCustomers } from '../customers/customers.service.js';
import { assertCanManageMember, assertManager } from '../tenancy/access.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import type { ToolOutcome } from './assistant.tools.js';

/**
 * Mona's changes. Nothing here runs when the model asks: `prepare` turns the
 * model's input into exactly what the matching app route accepts, checks it
 * with that route's own schema and the asker's permissions, and builds the
 * card the person confirms. Only after they press Confirm does `execute` run,
 * through the same service the app uses, which checks everything again
 * against the data as it is at that moment.
 *
 * Team invitations are deliberately not here: an invite link is shown once
 * and only its hash is stored, and Mona's transcript would keep the link.
 */

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'Use 24-hour HH:MM');
const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const cents = (usd: number) => Math.round(usd * 100);
const uuid = z.uuid();
const weekSchema = z.array(z.object({ day: z.enum(DAYS), open: time, close: time })).max(42);
const dayOffSchema = z.object({
  date: localDateSchema,
  /** The last day of a run of days off, inclusive. Closed days only. */
  last_date: localDateSchema.optional(),
  closed: z.boolean(),
  open: time.optional(),
  close: time.optional(),
  note: z.string().max(200).optional(),
});
/** The longest run of days one card may close: a month. */
const MAX_DAYS_OFF = 31;

const inputs = {
  book_appointment: z.object({
    team_member_id: uuid,
    service_id: uuid,
    date: localDateSchema,
    time,
    client_id: uuid.optional(),
    new_client: z.object({ name: z.string(), email: z.string().optional(), phone: z.string().optional() }).optional(),
    internal_notes: z.string().optional(),
  }),
  update_appointment: z.object({
    appointment_id: uuid,
    date: localDateSchema.optional(),
    time: time.optional(),
    status: z.enum(['COMPLETED', 'NO_SHOW', 'CANCELLED', 'CONFIRMED']).optional(),
    cancel_reason: z.string().optional(),
    internal_notes: z.string().nullable().optional(),
    payment_method: paymentMethodSchema.optional(),
    tip_usd: z.number().min(0).optional(),
    final_price_usd: z.number().min(0).optional(),
  }),
  update_business: z.object({
    name: z.string().optional(),
    phone: z.string().nullable().optional(),
    address: z.object({ line: z.string(), city: z.string(), state: usStateSchema, zip: z.string() }).optional(),
    slot_interval_min: z.number().int().optional(),
    minimum_notice_min: z.number().int().optional(),
    bookable_days_ahead: z.number().int().optional(),
    cancel_window_hours: z.number().int().optional(),
  }),
  set_business_hours: z.object({ days: weekSchema }),
  add_business_closure: dayOffSchema,
  set_team_member_hours: z.object({ team_member_id: uuid, days: weekSchema }),
  add_time_off: dayOffSchema.extend({ team_member_id: uuid }),
  block_time: z.object({ team_member_id: uuid, date: localDateSchema, from: time, to: time, note: z.string().optional() }),
  remove_time_block: z.object({ block_id: uuid }),
  add_services: z.object({
    team_member_id: uuid.optional(),
    services: z.array(
      z.object({
        name: z.string(),
        price_usd: z.number().min(0),
        duration_min: z.number().int(),
        buffer_min: z.number().int().optional(),
        description: z.string().optional(),
      }),
    ),
  }),
  update_service: z.object({
    service_id: uuid,
    name: z.string().optional(),
    price_usd: z.number().min(0).optional(),
    duration_min: z.number().int().optional(),
    buffer_min: z.number().int().optional(),
    description: z.string().nullable().optional(),
    active: z.boolean().optional(),
  }),
  update_profile: z.object({ team_member_id: uuid, display_name: z.string().optional(), bio: z.string().nullable().optional() }),
} satisfies Record<AssistantAction, z.ZodType>;

const date = { type: 'string', description: 'Date in the business’s time zone, YYYY-MM-DD.' } as const;
const hhmm = { type: 'string', description: 'Local time, 24-hour HH:MM.' } as const;
const memberId = { type: 'string', description: 'A team member id from list_team.' } as const;
const week = {
  type: 'array',
  description: 'The whole week. Every open window, one entry each; a day with no entry is closed.',
  items: {
    type: 'object',
    properties: { day: { type: 'string', enum: [...DAYS] }, open: hhmm, close: hhmm },
    required: ['day', 'open', 'close'],
    additionalProperties: false,
  },
} as const;
const dayOff = {
  date,
  last_date: { type: 'string', description: 'Optional, closed days only: the last day of a run of days off, inclusive, YYYY-MM-DD (at most 31 days). Leave out for one day.' },
  closed: { type: 'boolean', description: 'true for closed all day; false for special hours given by open and close.' },
  open: hhmm,
  close: hhmm,
  note: { type: 'string', description: 'Optional, e.g. "Holiday".' },
} as const;
const CONFIRM = ' Nothing changes until the person confirms the card the app shows them; then you get the result.';

/** Tool definitions for the changes, after the read tools, in a fixed order for the prompt cache. */
export const ACTION_TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'book_appointment',
    description:
      'Propose booking an appointment for a client: an existing client by id (find_clients first), or a new client by name with optional email and phone. Check find_open_times first; a time that is not open is still allowed but flagged.' +
      CONFIRM,
    input_schema: {
      type: 'object',
      properties: {
        team_member_id: memberId,
        service_id: { type: 'string', description: 'One of that team member’s services, from list_services.' },
        date,
        time: hhmm,
        client_id: { type: 'string', description: 'An existing client’s id. Give this or new_client.' },
        new_client: {
          type: 'object',
          properties: { name: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' } },
          required: ['name'],
          additionalProperties: false,
        },
        internal_notes: { type: 'string', description: 'Staff-only note.' },
      },
      required: ['team_member_id', 'service_id', 'date', 'time'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_appointment',
    description:
      'Propose a change to one appointment (id from get_schedule): move it (date and time together), cancel it (status CANCELLED, optional cancel_reason), mark it COMPLETED (optionally with payment_method, tip_usd and final_price_usd, what they were actually charged when it was not the listed price, e.g. a starting-at price) or NO_SHOW, confirm a pending booking (CONFIRMED), or set its staff-only notes. Completed is allowed from the start time, no-show from 15 minutes after it.' +
      CONFIRM,
    input_schema: {
      type: 'object',
      properties: {
        appointment_id: { type: 'string' },
        date,
        time: hhmm,
        status: { type: 'string', enum: ['COMPLETED', 'NO_SHOW', 'CANCELLED', 'CONFIRMED'] },
        cancel_reason: { type: 'string' },
        internal_notes: { type: ['string', 'null'] },
        payment_method: { type: 'string', enum: [...paymentMethodSchema.options] },
        tip_usd: { type: 'number' },
        final_price_usd: { type: 'number' },
      },
      required: ['appointment_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_business',
    description:
      'Managers only. Propose changes to the business’s name, public phone (null removes it), public address, or online booking rules: start-time grid in minutes (5 to 60, a multiple of 5), minimum notice in minutes, how many days ahead clients can book, and until how many hours before clients can cancel. Include only what changes.' +
      CONFIRM,
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        phone: { type: ['string', 'null'] },
        address: {
          type: 'object',
          properties: {
            line: { type: 'string' },
            city: { type: 'string' },
            state: { type: 'string', description: 'Two-letter US state code.' },
            zip: { type: 'string' },
          },
          required: ['line', 'city', 'state', 'zip'],
          additionalProperties: false,
        },
        slot_interval_min: { type: 'integer' },
        minimum_notice_min: { type: 'integer' },
        bookable_days_ahead: { type: 'integer' },
        cancel_window_hours: { type: 'integer' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'set_business_hours',
    description: 'Managers only. Propose the business’s weekly opening hours. Replaces the whole week.' + CONFIRM,
    input_schema: { type: 'object', properties: { days: week }, required: ['days'], additionalProperties: false },
  },
  {
    name: 'add_business_closure',
    description: 'Managers only. Propose closing the business on one date or a run of dates (last_date), or opening it with special hours on one date.' + CONFIRM,
    input_schema: { type: 'object', properties: dayOff, required: ['date', 'closed'], additionalProperties: false },
  },
  {
    name: 'set_team_member_hours',
    description:
      'Propose a team member’s own weekly working hours; they must fit inside the business’s opening hours. Replaces their whole week. Anyone may set their own; managers anyone’s.' +
      CONFIRM,
    input_schema: {
      type: 'object',
      properties: { team_member_id: memberId, days: week },
      required: ['team_member_id', 'days'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_time_off',
    description:
      'Propose whole days off for a team member (one date, or a run of dates with last_date, such as a vacation), or special working hours on one date. For part of a day, use block_time instead.' +
      CONFIRM,
    input_schema: {
      type: 'object',
      properties: { team_member_id: memberId, ...dayOff },
      required: ['team_member_id', 'date', 'closed'],
      additionalProperties: false,
    },
  },
  {
    name: 'block_time',
    description:
      'Propose blocking out part of one day for a team member: stepping out, a long lunch, an errand. The time stops being offered online and nothing can be booked into it. Refused if they have an appointment in that time, and it must not have already passed. Anyone may block their own time; managers anyone’s. Whole days off are add_time_off.' +
      CONFIRM,
    input_schema: {
      type: 'object',
      properties: {
        team_member_id: memberId,
        date,
        from: hhmm,
        to: { type: 'string', description: 'Local time, 24-hour HH:MM; 24:00 for midnight.' },
        note: { type: 'string', description: 'Optional, staff-only, e.g. "Doctor".' },
      },
      required: ['team_member_id', 'date', 'from', 'to'],
      additionalProperties: false,
    },
  },
  {
    name: 'remove_time_block',
    description: 'Propose removing a block of blocked-out time (its id from blockedTime in get_schedule), which opens that time again.' + CONFIRM,
    input_schema: { type: 'object', properties: { block_id: { type: 'string' } }, required: ['block_id'], additionalProperties: false },
  },
  {
    name: 'add_services',
    description:
      'Propose adding services to one team member’s menu (their own if team_member_id is left out). Prices in US dollars; durations and buffers in minutes, multiples of 5. Never guess a price: ask. A name already on the business menu adds that service at this person’s own price and duration; a new name also adds it to the menu, which only a manager may do.' +
      CONFIRM,
    input_schema: {
      type: 'object',
      properties: {
        team_member_id: memberId,
        services: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              price_usd: { type: 'number' },
              duration_min: { type: 'integer' },
              buffer_min: { type: 'integer', description: 'Cleanup time after it, if any.' },
              description: { type: 'string' },
            },
            required: ['name', 'price_usd', 'duration_min'],
            additionalProperties: false,
          },
        },
      },
      required: ['services'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_service',
    description: 'Propose changing one service (id from list_services): name, price, duration, buffer, description, or whether it is offered (active). Price, duration and buffer are that team member’s own. The name and description belong to the business menu and change it for everyone who offers the service; they and active are managers only.' + CONFIRM,
    input_schema: {
      type: 'object',
      properties: {
        service_id: { type: 'string' },
        name: { type: 'string' },
        price_usd: { type: 'number' },
        duration_min: { type: 'integer' },
        buffer_min: { type: 'integer' },
        description: { type: ['string', 'null'] },
        active: { type: 'boolean' },
      },
      required: ['service_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_profile',
    description: 'Propose a team member’s display name or short bio shown on the booking page. Anyone may edit their own; managers anyone’s.' + CONFIRM,
    input_schema: {
      type: 'object',
      properties: { team_member_id: memberId, display_name: { type: 'string' }, bio: { type: ['string', 'null'] } },
      required: ['team_member_id'],
      additionalProperties: false,
    },
  },
];

/** A change the person has been asked to confirm. Stored as JSON until they answer. */
export interface Proposal {
  toolUseId: string;
  action: AssistantAction;
  /** The service input, already checked with the app route's own schema. */
  args: Record<string, unknown>;
  /** The id the action is about, for the service call and the audit row. */
  targetId: string | null;
  preview: ActionPreview;
}

type Prepared = { ok: true; proposal: Omit<Proposal, 'toolUseId'> } | { ok: false; error: string };

const text = (v: string): PreviewValue => ({ t: 'text', v });
const weekly = (rules: { weekday: number; startMinutes: number; endMinutes: number }[]): PreviewValue => ({ t: 'weekly', rules });
const rulesOf = (days: z.infer<typeof weekSchema>) =>
  days.map((d) => ({ weekday: DAYS.indexOf(d.day), startMinutes: toMinutes(d.open), endMinutes: toMinutes(d.close) }));
const firstIssue = (err: z.ZodError) => {
  const issue = err.issues[0];
  return issue ? `${issue.path.join('.') || 'input'}: ${issue.message}` : 'Invalid input';
};

@Injectable()
export class AssistantActions {
  private readonly logger = new Logger(AssistantActions.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentsService,
    private readonly members: MembersService,
    private readonly services: ServicesService,
    private readonly availability: AvailabilityService,
    private readonly salonHours: SalonHoursService,
    private readonly salons: SalonsService,
    private readonly audit: AuditService,
    private readonly blocks: TimeBlocksService,
  ) {}

  isAction(name: string): name is AssistantAction {
    return (ASSISTANT_ACTIONS as readonly string[]).includes(name);
  }

  /** Checks a proposed change and builds its card. Never changes anything. */
  async prepare(tenant: TenantContext, action: AssistantAction, rawInput: unknown): Promise<Prepared> {
    const parsed = inputs[action].safeParse(rawInput ?? {});
    if (!parsed.success) return { ok: false, error: `Invalid input. ${firstIssue(parsed.error)}` };
    try {
      return { ok: true, proposal: await this.build(tenant, action, parsed.data) };
    } catch (err) {
      // The shared schemas may come from another copy of zod, so match by name too.
      if (err instanceof z.ZodError || (err as Error | null)?.name === 'ZodError') {
        return { ok: false, error: `Not allowed as given. ${firstIssue(err as z.ZodError)}` };
      }
      if (err instanceof HttpException) return { ok: false, error: err.message };
      throw err;
    }
  }

  /** Runs a confirmed change through the app's own service and records it. Failures come back as results, never thrown. */
  async execute(tenant: TenantContext, user: AuthenticatedUser, p: Proposal): Promise<ToolOutcome & { changed: boolean }> {
    try {
      const { entityType, entityId, result } = await this.run(tenant, user, p);
      await this.audit.record({
        user,
        salonId: tenant.salonId,
        action: `assistant.${p.action}`,
        entityType,
        entityId,
        after: p.args,
      });
      return { content: JSON.stringify({ done: true, ...result }), isError: false, changed: true };
    } catch (err) {
      if (err instanceof HttpException) return { content: `Not done: ${err.message}`, isError: true, changed: false };
      this.logger.error(`Mona action ${p.action} failed`, err instanceof Error ? err.stack : String(err));
      return { content: 'Not done: something went wrong on our side.', isError: true, changed: false };
    }
  }

  private async run(tenant: TenantContext, user: AuthenticatedUser, p: Proposal) {
    const a = p.args as never;
    switch (p.action) {
      case 'book_appointment': {
        const appt = await this.appointments.bookStaff(tenant, a, user);
        return { entityType: 'Appointment', entityId: appt.id, result: { appointmentId: appt.id, status: appt.status } };
      }
      case 'update_appointment': {
        const appt = await this.appointments.updateStaff(tenant, p.targetId!, a, user);
        return { entityType: 'Appointment', entityId: appt.id, result: { appointmentId: appt.id, status: appt.status } };
      }
      case 'update_business':
        assertManager(tenant);
        await this.salons.update(tenant.salonId, a, tenant.membership?.id);
        return { entityType: 'Salon', entityId: tenant.salonId, result: {} };
      case 'set_business_hours':
        assertManager(tenant);
        await this.salonHours.replaceRules(tenant.salonId, a, tenant.membership?.id);
        return { entityType: 'Salon', entityId: tenant.salonId, result: {} };
      case 'add_business_closure':
        assertManager(tenant);
        for (const day of datesOf(p.args)) await this.salonHours.addException(tenant.salonId, oneDate(p.args, day));
        return { entityType: 'Salon', entityId: tenant.salonId, result: {} };
      case 'set_team_member_hours':
        await this.availability.replaceRules(tenant, p.targetId!, a);
        return { entityType: 'SalonMembership', entityId: p.targetId, result: {} };
      case 'add_time_off':
        for (const day of datesOf(p.args)) await this.availability.addException(tenant, p.targetId!, oneDate(p.args, day));
        return { entityType: 'SalonMembership', entityId: p.targetId, result: {} };
      case 'block_time': {
        const block = await this.blocks.create(tenant, a, user.id);
        return { entityType: 'TimeBlock', entityId: block.id, result: { blockId: block.id } };
      }
      case 'remove_time_block':
        await this.blocks.remove(tenant, p.targetId!);
        return { entityType: 'TimeBlock', entityId: p.targetId, result: {} };
      case 'add_services': {
        const created = await this.services.createMany(tenant, a);
        return { entityType: 'Service', entityId: created[0]?.id ?? null, result: { serviceIds: created.map((s) => s.id) } };
      }
      case 'update_service':
        await this.services.update(tenant, p.targetId!, a);
        return { entityType: 'Service', entityId: p.targetId, result: {} };
      case 'update_profile':
        assertCanManageMember(tenant, p.targetId!);
        await this.members.update(tenant, p.targetId!, a);
        return { entityType: 'SalonMembership', entityId: p.targetId, result: {} };
    }
  }

  private async build(tenant: TenantContext, action: AssistantAction, input: unknown): Promise<Omit<Proposal, 'toolUseId'>> {
    const fields: ActionPreview['fields'] = [];
    const notices: ActionPreview['notices'] = [];
    const done = (args: Record<string, unknown>, targetId: string | null) => ({
      action,
      args,
      targetId,
      preview: { action, fields, notices },
    });

    switch (action) {
      case 'book_appointment': {
        const i = input as z.infer<typeof inputs.book_appointment>;
        const salon = await this.salons.getById(tenant.salonId);
        const startAt = localToUtc(i.date, toMinutes(i.time), salon.timezone);
        if (startAt.getTime() < Date.now()) throw new BadRequestException('That time has already passed.');
        const args = staffBookAppointmentSchema.parse({
          designerId: i.team_member_id,
          serviceId: i.service_id,
          startAt: startAt.toISOString(),
          customerId: i.client_id,
          customer: i.client_id ? undefined : i.new_client,
          internalNotes: i.internal_notes,
        });
        assertCanManageMember(tenant, args.designerId);
        const [member, service] = await Promise.all([this.members.get(tenant, args.designerId), this.serviceOf(tenant, args.serviceId)]);
        if (service.designerId !== args.designerId) throw new BadRequestException('That service is not on that team member’s menu.');
        const client = args.customerId
          ? // Only a client this person can see (see visibleCustomers), or the card would name someone they may not.
            await this.prisma.customer.findFirst({
              where: { id: args.customerId, salonId: tenant.salonId, ...visibleCustomers(tenant) },
              select: { name: true, email: true },
            })
          : { name: args.customer!.name, email: args.customer!.email ?? null };
        if (!client) throw new NotFoundException('Client not found');

        fields.push(
          { key: args.customerId ? 'client' : 'newClient', value: text(client.name) },
          { key: 'teamMember', value: text(member.displayName) },
          { key: 'service', value: text(service.name) },
          { key: 'when', value: { t: 'when', iso: args.startAt, tz: salon.timezone } },
          { key: 'duration', value: { t: 'duration', min: service.durationMin } },
          { key: 'price', value: { t: 'money', cents: service.priceCents } },
        );
        if (args.internalNotes) fields.push({ key: 'internalNotes', value: text(args.internalNotes) });
        if (!(await this.isOpenTime(tenant, args.designerId, args.serviceId, i.date, args.startAt))) notices.push('notAnOpenTime');
        if (client.email) notices.push('clientEmailed');
        return done(args, null);
      }

      case 'update_appointment': {
        const i = input as z.infer<typeof inputs.update_appointment>;
        const appt = await this.prisma.appointment.findFirst({
          where: { id: i.appointment_id, salonId: tenant.salonId },
          select: {
            id: true,
            designerId: true,
            serviceId: true,
            startAt: true,
            serviceNameSnapshot: true,
            customer: { select: { name: true, email: true } },
            designer: { select: { displayName: true } },
          },
        });
        if (!appt) throw new NotFoundException('Appointment not found');
        assertCanManageMember(tenant, appt.designerId);
        if ((i.date === undefined) !== (i.time === undefined)) throw new BadRequestException('To move it, give both date and time.');
        const salon = await this.salons.getById(tenant.salonId);
        const startAt = i.date && i.time ? localToUtc(i.date, toMinutes(i.time), salon.timezone).toISOString() : undefined;

        const args = updateAppointmentSchema.parse({
          startAt,
          status: i.status,
          cancelReason: i.status === 'CANCELLED' ? i.cancel_reason : undefined,
          internalNotes: i.internal_notes,
          paymentMethod: i.payment_method,
          tipCents: i.tip_usd === undefined ? undefined : cents(i.tip_usd),
          finalPriceCents: i.final_price_usd === undefined ? undefined : cents(i.final_price_usd),
        });
        if (Object.values(args).every((v) => v === undefined)) throw new BadRequestException('Nothing to change.');

        fields.push(
          { key: 'client', value: text(appt.customer.name) },
          { key: 'service', value: text(appt.serviceNameSnapshot) },
          { key: 'teamMember', value: text(appt.designer.displayName) },
          { key: 'when', value: { t: 'when', iso: appt.startAt.toISOString(), tz: salon.timezone } },
        );
        if (args.startAt) {
          fields.push({ key: 'newTime', value: { t: 'when', iso: args.startAt, tz: salon.timezone } });
          if (appt.serviceId && !(await this.isOpenTime(tenant, appt.designerId, appt.serviceId, i.date!, args.startAt, appt.id))) {
            notices.push('notAnOpenTime');
          }
        }
        if (args.status) fields.push({ key: 'status', value: { t: 'status', v: args.status } });
        if (args.cancelReason) fields.push({ key: 'cancelReason', value: text(args.cancelReason) });
        if (args.internalNotes !== undefined) fields.push({ key: 'internalNotes', value: text(args.internalNotes ?? '') });
        if (args.paymentMethod) fields.push({ key: 'paymentMethod', value: { t: 'payment', v: args.paymentMethod } });
        if (args.finalPriceCents !== undefined && args.finalPriceCents !== null) fields.push({ key: 'finalPrice', value: { t: 'money', cents: args.finalPriceCents } });
        if (args.tipCents !== undefined && args.tipCents !== null) fields.push({ key: 'tip', value: { t: 'money', cents: args.tipCents } });
        if ((args.startAt || args.status === 'CANCELLED') && appt.customer.email) notices.push('clientEmailed');
        return done(args, appt.id);
      }

      case 'update_business': {
        assertManager(tenant);
        const i = input as z.infer<typeof inputs.update_business>;
        const args = updateSalonSchema.parse({
          name: i.name,
          phone: i.phone,
          address: i.address,
          slotIntervalMin: i.slot_interval_min,
          leadTimeMin: i.minimum_notice_min,
          maxAdvanceDays: i.bookable_days_ahead,
          cancelWindowHours: i.cancel_window_hours,
        });
        if (Object.values(args).every((v) => v === undefined)) throw new BadRequestException('Nothing to change.');
        if (args.name) fields.push({ key: 'name', value: text(args.name) });
        if (args.phone !== undefined) fields.push({ key: 'phone', value: text(args.phone ?? '') });
        if (i.address) fields.push({ key: 'address', value: text(`${i.address.line}, ${i.address.city}, ${i.address.state} ${i.address.zip}`) });
        if (args.slotIntervalMin) fields.push({ key: 'slotInterval', value: { t: 'duration', min: args.slotIntervalMin } });
        if (args.leadTimeMin !== undefined) fields.push({ key: 'minimumNotice', value: { t: 'duration', min: args.leadTimeMin } });
        if (args.maxAdvanceDays) fields.push({ key: 'bookableDaysAhead', value: text(String(args.maxAdvanceDays)) });
        if (args.cancelWindowHours !== undefined) fields.push({ key: 'cancelWindow', value: { t: 'duration', min: args.cancelWindowHours * 60 } });
        return done(args, tenant.salonId);
      }

      case 'set_business_hours': {
        assertManager(tenant);
        const args = replaceAvailabilityRulesSchema.parse({ rules: rulesOf((input as z.infer<typeof inputs.set_business_hours>).days) });
        fields.push({ key: 'weeklyHours', value: weekly(args.rules) });
        notices.push('replacesWeek');
        return done(args, tenant.salonId);
      }

      case 'add_business_closure': {
        assertManager(tenant);
        const args = this.dayOff(input as z.infer<typeof dayOffSchema>);
        this.dayOffFields(fields, args);
        if (args.type === 'OFF' && (await this.bookedIn(tenant, null, args))) notices.push('bookedStay');
        return done(args, tenant.salonId);
      }

      case 'set_team_member_hours': {
        const i = input as z.infer<typeof inputs.set_team_member_hours>;
        assertCanManageMember(tenant, i.team_member_id);
        const member = await this.members.get(tenant, i.team_member_id);
        const args = replaceAvailabilityRulesSchema.parse({ rules: rulesOf(i.days) });
        fields.push({ key: 'teamMember', value: text(member.displayName) }, { key: 'weeklyHours', value: weekly(args.rules) });
        notices.push('replacesWeek');
        return done(args, member.id);
      }

      case 'add_time_off': {
        const i = input as z.infer<typeof inputs.add_time_off>;
        assertCanManageMember(tenant, i.team_member_id);
        const member = await this.members.get(tenant, i.team_member_id);
        const args = this.dayOff(i);
        fields.push({ key: 'teamMember', value: text(member.displayName) });
        this.dayOffFields(fields, args);
        if (args.type === 'OFF' && (await this.bookedIn(tenant, member.id, args))) notices.push('bookedStay');
        return done(args, member.id);
      }

      case 'block_time': {
        const i = input as z.infer<typeof inputs.block_time>;
        const salon = await this.salons.getById(tenant.salonId);
        const from = toMinutes(i.from);
        const to = toMinutes(i.to);
        const args = createTimeBlockSchema.parse({
          designerId: i.team_member_id,
          startAt: localToUtc(i.date, from, salon.timezone).toISOString(),
          endAt: localToUtc(i.date, to, salon.timezone).toISOString(),
          note: i.note,
        });
        // The app's own checks, now: an appointment in the way comes back before any card.
        const { member } = await this.blocks.check(tenant, args);
        fields.push(
          { key: 'teamMember', value: text(member.displayName) },
          { key: 'date', value: { t: 'date', v: i.date } },
          { key: 'blockedTime', value: { t: 'hours', start: from, end: to } },
        );
        if (args.note) fields.push({ key: 'note', value: text(args.note) });
        return done(args, member.id);
      }

      case 'remove_time_block': {
        const i = input as z.infer<typeof inputs.remove_time_block>;
        const block = await this.blocks.findVisible(tenant, i.block_id);
        assertCanManageMember(tenant, block.designerId);
        const salon = await this.salons.getById(tenant.salonId);
        const start = utcToLocal(new Date(block.startAt), salon.timezone);
        const end = utcToLocal(new Date(block.endAt), salon.timezone);
        fields.push(
          { key: 'teamMember', value: text(block.designerName) },
          { key: 'date', value: { t: 'date', v: start.date } },
          { key: 'blockedTime', value: { t: 'hours', start: start.minutes, end: end.date > start.date ? 1440 : end.minutes } },
        );
        if (block.note) fields.push({ key: 'note', value: text(block.note) });
        return done({}, block.id);
      }

      case 'add_services': {
        const i = input as z.infer<typeof inputs.add_services>;
        const designerId = i.team_member_id ?? tenant.membership?.id;
        if (!designerId) throw new BadRequestException('Say whose menu these go on.');
        assertCanManageMember(tenant, designerId);
        const member = await this.members.get(tenant, designerId);
        const args = createServicesInputSchema.parse({
          designerId,
          services: i.services.map((s) => ({
            name: s.name,
            priceCents: cents(s.price_usd),
            durationMin: s.duration_min,
            // Left out, the business's starting buffer for that service.
            bufferMin: s.buffer_min,
            description: s.description ?? null,
          })),
        });
        await this.services.assertCanOffer(tenant, designerId, args.services.map((s) => s.name));
        fields.push(
          { key: 'teamMember', value: text(member.displayName) },
          { key: 'services', value: { t: 'services', v: args.services.map((s) => ({ name: s.name, cents: s.priceCents, min: s.durationMin })) } },
        );
        return done(args, member.id);
      }

      case 'update_service': {
        const i = input as z.infer<typeof inputs.update_service>;
        const service = await this.serviceOf(tenant, i.service_id);
        assertCanManageMember(tenant, service.designerId);
        const args = updateServiceSchema.parse({
          name: i.name,
          priceCents: i.price_usd === undefined ? undefined : cents(i.price_usd),
          durationMin: i.duration_min,
          bufferMin: i.buffer_min,
          description: i.description,
          active: i.active,
        });
        if (Object.values(args).every((v) => v === undefined)) throw new BadRequestException('Nothing to change.');
        // The name and description are the menu item's: only a manager changes them, and for everyone who offers it.
        const itemChange = (args.name !== undefined && args.name !== service.name) || (args.description !== undefined && args.description !== service.description);
        if (itemChange || (args.active !== undefined && args.active !== service.active)) assertManager(tenant);
        if (itemChange) {
          notices.push('everyonesCopy');
        }
        fields.push({ key: 'service', value: text(service.name) });
        if (args.name) fields.push({ key: 'name', value: text(args.name) });
        if (args.priceCents !== undefined) fields.push({ key: 'price', value: { t: 'money', cents: args.priceCents } });
        if (args.durationMin) fields.push({ key: 'duration', value: { t: 'duration', min: args.durationMin } });
        if (args.bufferMin !== undefined) fields.push({ key: 'buffer', value: { t: 'duration', min: args.bufferMin } });
        if (args.description !== undefined) fields.push({ key: 'description', value: text(args.description ?? '') });
        if (args.active !== undefined) fields.push({ key: 'active', value: { t: 'yesNo', v: args.active } });
        return done(args, service.id);
      }

      case 'update_profile': {
        const i = input as z.infer<typeof inputs.update_profile>;
        assertCanManageMember(tenant, i.team_member_id);
        const member = await this.members.get(tenant, i.team_member_id);
        // Roles are never changed through Mona: that stays in Settings → Team.
        const args = updateMemberSchema.pick({ displayName: true, bio: true }).parse({ displayName: i.display_name, bio: i.bio });
        if (args.displayName === undefined && args.bio === undefined) throw new BadRequestException('Nothing to change.');
        fields.push({ key: 'teamMember', value: text(member.displayName) });
        if (args.displayName) fields.push({ key: 'displayName', value: text(args.displayName) });
        if (args.bio !== undefined) fields.push({ key: 'bio', value: text(args.bio ?? '') });
        return done(args, member.id);
      }
    }
  }

  /**
   * The app's exception input for one date, plus `lastDate` for a run of
   * days off, which execute applies one date at a time through the same
   * service call the Hours screen makes.
   */
  private dayOff(i: z.infer<typeof dayOffSchema>) {
    const run = i.last_date !== undefined && i.last_date !== i.date;
    if (run) {
      if (!i.closed) throw new BadRequestException('Special hours are for one date at a time. A run of dates is for days off.');
      const span = daysBetween(i.date, i.last_date!);
      if (span < 0) throw new BadRequestException('last_date is before date.');
      if (span >= MAX_DAYS_OFF) throw new BadRequestException(`At most ${MAX_DAYS_OFF} days at a time.`);
    }
    const one = this.oneDayOff(i);
    return run ? { ...one, lastDate: i.last_date } : one;
  }

  private oneDayOff(i: z.infer<typeof dayOffSchema>) {
    return createAvailabilityExceptionSchema.parse({
      date: i.date,
      type: i.closed ? 'OFF' : 'CUSTOM',
      startMinutes: i.closed || !i.open ? undefined : toMinutes(i.open),
      endMinutes: i.closed || !i.close ? undefined : toMinutes(i.close),
      note: i.note,
    });
  }

  /** Whether open appointments already fall on these days: they stay booked, so the card says so. */
  private async bookedIn(tenant: TenantContext, designerId: string | null, e: { date: string; lastDate?: string }) {
    const tz = (await this.salons.getById(tenant.salonId)).timezone;
    const count = await this.prisma.appointment.count({
      where: {
        salonId: tenant.salonId,
        ...(designerId ? { designerId } : {}),
        status: { in: [...BLOCKING_STATUSES] },
        startAt: { gte: localToUtc(e.date, 0, tz), lt: localToUtc(e.lastDate ?? e.date, 1440, tz) },
      },
    });
    return count > 0;
  }

  private dayOffFields(fields: ActionPreview['fields'], e: { date: string; lastDate?: string; startMinutes?: number; endMinutes?: number; note?: string }) {
    fields.push(
      { key: 'date', value: { t: 'date', v: e.date } },
      ...(e.lastDate ? [{ key: 'lastDate', value: { t: 'date', v: e.lastDate } as PreviewValue }] : []),
      { key: 'hours', value: { t: 'hours', start: e.startMinutes ?? null, end: e.endMinutes ?? null } },
    );
    if (e.note) fields.push({ key: 'note', value: text(e.note) });
  }

  private async serviceOf(tenant: TenantContext, id: string) {
    const service = (await this.services.list(tenant)).find((s) => s.id === id);
    if (!service) throw new NotFoundException('Service not found');
    return service;
  }

  /** Would the schedule offer this start? Staff may book outside it; the card just says so. */
  private async isOpenTime(
    tenant: TenantContext,
    designerId: string,
    serviceId: string,
    day: string,
    startAt: string,
    excludeAppointmentId?: string,
  ): Promise<boolean> {
    try {
      const res = await this.appointments.staffAvailability(tenant, { designerId, serviceId, from: day, days: 1, excludeAppointmentId });
      const at = new Date(startAt).getTime();
      return res.days.some((d) => d.slots.some((s) => new Date(s.startAt).getTime() === at));
    } catch {
      return false;
    }
  }
}

/** Every date a day-off proposal covers: one, or date through lastDate. */
function datesOf(args: Record<string, unknown>): string[] {
  const first = args.date as string;
  const last = (args.lastDate as string | undefined) ?? first;
  return Array.from({ length: daysBetween(first, last) + 1 }, (_, i) => addDays(first, i));
}

/** The stored proposal as the app's input for one of its dates. */
function oneDate(args: Record<string, unknown>, date: string) {
  const { lastDate: _lastDate, ...one } = args;
  return { ...one, date } as never;
}
