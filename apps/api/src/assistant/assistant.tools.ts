import type Anthropic from '@anthropic-ai/sdk';
import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { addDays, daysBetween, localDateSchema, type SalonRole, utcToLocal } from '@reserivo/shared';
import { z } from 'zod';
import { AppointmentsService } from '../appointments/appointments.service.js';
import { TimeBlocksService } from '../appointments/time-blocks.service.js';
import { AvailabilityService } from '../availability/availability.service.js';
import type { Env } from '../config/env.js';
import { CustomersService } from '../customers/customers.service.js';
import { MembersService } from '../members/members.service.js';
import { SalonHoursService } from '../salon-hours/salon-hours.service.js';
import { SalonsService } from '../salons/salons.service.js';
import { ServicesService } from '../services/services.service.js';
import type { TenantContext } from '../tenancy/tenant.types.js';

/**
 * Mona's tools. Phase 1 is read-only, and every tool is a thin wrapper over a
 * service the app's own pages already call, handed the asker's own
 * TenantContext. That is the whole access model: whatever the person could
 * see on screen, Mona can see for them, and nothing more. Contact fields
 * reach her only when the service includes them, which is managers only.
 *
 * Nothing here takes a business id from the model. The business is the one
 * the route's guard approved, so a prompt cannot point her at another one.
 */

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ROLE_LABEL: Record<SalonRole, string> = { MANAGER: 'manager', DESIGNER: 'takes appointments' };
const MAX_RANGE_DAYS = 31;
const MAX_ROWS = 200;

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const usd = (cents: number | null) => (cents === null ? null : cents / 100);

const uuid = z.uuid();
const inputs = {
  get_schedule: z.object({ from: localDateSchema, to: localDateSchema, team_member_id: uuid.optional() }),
  find_clients: z.object({ query: z.string().trim().max(100).optional(), tag: z.string().trim().max(30).optional() }),
  get_client: z.object({ client_id: uuid }),
  list_team: z.object({}),
  list_services: z.object({ team_member_id: uuid.optional() }),
  get_business: z.object({}),
  get_team_member_hours: z.object({ team_member_id: uuid }),
  find_open_times: z.object({
    team_member_id: uuid,
    service_id: uuid,
    from: localDateSchema,
    days: z.number().int().min(1).max(14).default(7),
  }),
} as const;
export type AssistantToolName = keyof typeof inputs;

const date = { type: 'string', description: 'Calendar date in the business’s time zone, YYYY-MM-DD.' } as const;
const memberId = { type: 'string', description: 'A team member id from list_team.' } as const;

/** Tool definitions, in a fixed order so the cached prompt prefix never changes. */
export const ASSISTANT_TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'get_schedule',
    description:
      'Appointments between two dates (inclusive, at most 31 days), in the business’s local time, with client, service, price, status and notes. Includes canceled and no-show appointments; check status. Also blockedTime: time team members blocked out within a day (nothing can be booked into it). Optionally one team member only.',
    input_schema: {
      type: 'object',
      properties: { from: date, to: date, team_member_id: memberId },
      required: ['from', 'to'],
      additionalProperties: false,
    },
  },
  {
    name: 'find_clients',
    description:
      'Search the business’s clients by name, email or phone, or list those with a tag. Returns at most 20. Email and phone are present only when the person asking is a manager.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Part of a name, email or phone number.' },
        tag: { type: 'string', description: 'Only clients with this exact tag.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_client',
    description:
      'One client’s record: notes, tags, visit statistics (visits, no-shows, cancellations, spend, tips) and their 20 most recent appointments.',
    input_schema: {
      type: 'object',
      properties: { client_id: { type: 'string', description: 'A client id from find_clients or get_schedule.' } },
      required: ['client_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_team',
    description: 'Everyone on the team, with their id and roles. Only people who take appointments have services, hours and open times.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_services',
    description: 'Services with price (USD), duration and whether they are active. Each team member has their own copy of a service.',
    input_schema: {
      type: 'object',
      properties: { team_member_id: memberId },
      additionalProperties: false,
    },
  },
  {
    name: 'get_business',
    description:
      'The business’s details: name, time zone, public contact details, booking page link, online booking policies, weekly opening hours and upcoming closures or special hours.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_team_member_hours',
    description: 'A team member’s own weekly working hours and their upcoming days off or special hours.',
    input_schema: {
      type: 'object',
      properties: { team_member_id: memberId },
      required: ['team_member_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'find_open_times',
    description:
      'Start times still open for one service with one team member, day by day, from a date for up to 14 days. These are times the team could book; the public booking page may offer fewer because of its notice period.',
    input_schema: {
      type: 'object',
      properties: {
        team_member_id: memberId,
        service_id: { type: 'string', description: 'A service id from list_services belonging to that team member.' },
        from: date,
        days: { type: 'integer', minimum: 1, maximum: 14, description: 'How many days to look at. Defaults to 7.' },
      },
      required: ['team_member_id', 'service_id', 'from'],
      additionalProperties: false,
    },
  },
];

export interface ToolOutcome {
  content: string;
  isError: boolean;
}

@Injectable()
export class AssistantTools {
  constructor(
    private readonly appointments: AppointmentsService,
    private readonly customers: CustomersService,
    private readonly members: MembersService,
    private readonly services: ServicesService,
    private readonly availability: AvailabilityService,
    private readonly salonHours: SalonHoursService,
    private readonly salons: SalonsService,
    private readonly config: ConfigService<Env, true>,
    private readonly blocks: TimeBlocksService,
  ) {}

  private isKnown(name: string): name is AssistantToolName {
    return name in inputs;
  }

  /** Runs one tool. Refusals and bad input come back as an error result for the model, never as a thrown error. */
  async run(tenant: TenantContext, name: string, rawInput: unknown): Promise<ToolOutcome> {
    if (!this.isKnown(name)) return { content: `Unknown tool: ${name}`, isError: true };
    // The API checks inputs against the JSON schema; zod is the second line, and gives typed data.
    const parsed = inputs[name].safeParse(rawInput ?? {});
    if (!parsed.success) return { content: `Invalid input: ${z.prettifyError(parsed.error)}`, isError: true };
    try {
      const result = await this.dispatch(tenant, name, parsed.data);
      return { content: JSON.stringify(result), isError: false };
    } catch (err) {
      // Not found, forbidden, bad request: the same message the app would show.
      if (err instanceof HttpException) return { content: err.message, isError: true };
      throw err;
    }
  }

  private async dispatch(tenant: TenantContext, name: AssistantToolName, input: unknown): Promise<unknown> {
    switch (name) {
      case 'get_schedule':
        return this.schedule(tenant, input as z.infer<typeof inputs.get_schedule>);
      case 'find_clients':
        return this.findClients(tenant, input as z.infer<typeof inputs.find_clients>);
      case 'get_client':
        return this.client(tenant, (input as z.infer<typeof inputs.get_client>).client_id);
      case 'list_team':
        return this.team(tenant);
      case 'list_services':
        return this.serviceList(tenant, (input as z.infer<typeof inputs.list_services>).team_member_id);
      case 'get_business':
        return this.business(tenant);
      case 'get_team_member_hours':
        return this.memberHours(tenant, (input as z.infer<typeof inputs.get_team_member_hours>).team_member_id);
      case 'find_open_times':
        return this.openTimes(tenant, input as z.infer<typeof inputs.find_open_times>);
    }
  }

  private async timezone(tenant: TenantContext): Promise<string> {
    return (await this.salons.getById(tenant.salonId)).timezone;
  }

  private async schedule(tenant: TenantContext, input: z.infer<typeof inputs.get_schedule>) {
    const span = daysBetween(input.from, input.to);
    if (span < 0) throw new HttpException('"to" is before "from"', 400);
    if (span >= MAX_RANGE_DAYS) throw new HttpException(`Ask for at most ${MAX_RANGE_DAYS} days at a time`, 400);

    const [timezone, rows, team, blocks] = await Promise.all([
      this.timezone(tenant),
      this.appointments.listStaff(tenant, { from: input.from, to: input.to, designerId: input.team_member_id }),
      this.members.list(tenant),
      // Scoped as in the app: a non-manager sees only their own.
      this.blocks.list(tenant, { from: input.from, to: input.to }),
    ]);
    const names = new Map(team.map((m) => [m.id, m.displayName]));
    const appointments = rows.slice(0, MAX_ROWS).map((a) => {
      const start = utcToLocal(new Date(a.startAt), timezone);
      const end = utcToLocal(new Date(a.endAt), timezone);
      return {
        id: a.id,
        date: start.date,
        weekday: WEEKDAYS[start.weekday],
        start: hhmm(start.minutes),
        end: hhmm(end.minutes),
        teamMemberId: a.designerId,
        teamMember: names.get(a.designerId) ?? 'former team member',
        client: a.customer,
        service: a.serviceName,
        priceUsd: usd(a.priceCents),
        // Starting at: the least it costs, not the final price.
        priceIsStartingAt: a.priceFrom,
        finalPriceUsd: usd(a.finalPriceCents),
        status: a.status,
        bookedBy: a.source === 'ONLINE' ? 'client online' : 'team',
        clientNotes: a.notes,
        internalNotes: a.internalNotes,
        cancelReason: a.cancelReason,
        paymentMethod: a.paymentMethod,
        tipUsd: usd(a.tipCents),
        discountUsd: usd(a.discountCents),
        // Recorded by a manager; a colleague's amount is hidden from non-managers.
        refunded: a.refund !== null,
        refundUsd: usd(a.refund?.amountCents ?? null),
        firstVisit: a.firstVisit,
      };
    });
    const blockedTime = blocks
      .filter((b) => !input.team_member_id || b.designerId === input.team_member_id)
      .map((b) => {
        const start = utcToLocal(new Date(b.startAt), timezone);
        const end = utcToLocal(new Date(b.endAt), timezone);
        return {
          id: b.id,
          date: start.date,
          start: hhmm(start.minutes),
          end: end.date > start.date ? '24:00' : hhmm(end.minutes),
          teamMemberId: b.designerId,
          teamMember: names.get(b.designerId) ?? 'former team member',
          note: b.note,
        };
      });
    return { timezone, count: rows.length, truncated: rows.length > MAX_ROWS, appointments, blockedTime };
  }

  private async findClients(tenant: TenantContext, input: z.infer<typeof inputs.find_clients>) {
    const rows = await this.customers.search(tenant, { q: input.query, tag: input.tag, limit: 20 });
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      tags: c.tags,
      notes: c.notes,
      blocked: c.blockedAt !== null,
      hasAccount: c.hasAccount,
    }));
  }

  private async client(tenant: TenantContext, id: string) {
    const [timezone, c] = await Promise.all([this.timezone(tenant), this.customers.detail(tenant, id)]);
    const local = (iso: string | null) => {
      if (!iso) return null;
      const t = utcToLocal(new Date(iso), timezone);
      return `${t.date} ${hhmm(t.minutes)}`;
    };
    return {
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      notes: c.notes,
      tags: c.tags,
      blocked: c.blockedAt !== null,
      hasAccount: c.hasAccount,
      stats: {
        visits: c.stats.visits,
        noShows: c.stats.noShows,
        cancellations: c.stats.cancellations,
        upcoming: c.stats.upcoming,
        spentUsd: usd(c.stats.spentCents),
        // No tip total: no screen shows one, so Mona does not say one either.
        // The per-visit tips and the average are below and in recentAppointments.
        tippedVisits: c.stats.tippedVisits,
        averageTipPercent: c.stats.avgTipPct,
        firstVisit: local(c.stats.firstVisitAt),
        lastVisit: local(c.stats.lastVisitAt),
      },
      recentAppointments: c.history.slice(0, 20).map((h) => ({
        when: local(h.startAt),
        status: h.status,
        service: h.serviceName,
        priceUsd: usd(h.priceCents),
        priceIsStartingAt: h.priceFrom,
        finalPriceUsd: usd(h.finalPriceCents),
        tipUsd: usd(h.tipCents),
        refundUsd: usd(h.refundCents),
        teamMember: h.designerName,
      })),
    };
  }

  private async team(tenant: TenantContext) {
    const team = await this.members.list(tenant);
    return team.map((m) => ({ id: m.id, name: m.displayName, roles: m.roles.map((r) => ROLE_LABEL[r]), bio: m.bio }));
  }

  private async serviceList(tenant: TenantContext, teamMemberId?: string) {
    const [rows, team] = await Promise.all([this.services.list(tenant, teamMemberId), this.members.list(tenant)]);
    const names = new Map(team.map((m) => [m.id, m.displayName]));
    return rows.map((s) => ({
      id: s.id,
      name: s.name,
      teamMemberId: s.designerId,
      teamMember: names.get(s.designerId) ?? 'former team member',
      category: s.category,
      description: s.description,
      priceUsd: usd(s.priceCents),
      priceIsStartingAt: s.priceFrom,
      durationMin: s.durationMin,
      bufferMin: s.bufferMin,
      active: s.active,
      canBeDoubleBooked: s.allowsDoubleBooking,
    }));
  }

  private async business(tenant: TenantContext) {
    const [salon, hours] = await Promise.all([this.salons.getById(tenant.salonId), this.salonHours.get(tenant.salonId)]);
    return {
      name: salon.name,
      timezone: salon.timezone,
      phone: salon.phone,
      address: salon.address,
      bookingPage: `${this.config.get('WEB_URL')}/${salon.slug}`,
      onlineBooking: {
        mode: salon.bookingMode === 'INVITE_ONLY' ? 'invitation only' : 'open to everyone',
        slotEveryMinutes: salon.slotIntervalMin,
        minimumNoticeMinutes: salon.leadTimeMin,
        bookableDaysAhead: salon.maxAdvanceDays,
        clientsCanCancelUntilHoursBefore: salon.cancelWindowHours,
        maxUpcomingBookingsPerClient: salon.maxUpcomingPerClient,
        emailsClientsForReviewAfterVisits: salon.reviewRequests,
      },
      openingHours: this.weekly(hours.rules),
      closuresAndSpecialHours: this.exceptions(hours.exceptions),
    };
  }

  private async memberHours(tenant: TenantContext, teamMemberId: string) {
    const hours = await this.availability.get(tenant, teamMemberId);
    return { weeklyHours: this.weekly(hours.rules), daysOffAndSpecialHours: this.exceptions(hours.exceptions) };
  }

  private async openTimes(tenant: TenantContext, input: z.infer<typeof inputs.find_open_times>) {
    const res = await this.appointments.staffAvailability(tenant, {
      designerId: input.team_member_id,
      serviceId: input.service_id,
      from: input.from,
      days: input.days,
    });
    return {
      timezone: res.timezone,
      durationMin: res.durationMin,
      through: addDays(input.from, input.days - 1),
      days: res.days.map((d) => ({ date: d.date, times: d.slots.map((s) => hhmm(s.startMinutes)) })),
    };
  }

  private weekly(rules: { weekday: number; startMinutes: number; endMinutes: number }[]) {
    return WEEKDAYS.map((day, weekday) => {
      const windows = rules.filter((r) => r.weekday === weekday).map((r) => `${hhmm(r.startMinutes)}–${hhmm(r.endMinutes)}`);
      return { day, hours: windows.length ? windows.join(', ') : 'closed' };
    });
  }

  private exceptions(rows: { date: string; type: string; startMinutes: number | null; endMinutes: number | null; note: string | null }[]) {
    return rows.slice(0, 30).map((e) => ({
      date: e.date,
      hours: e.type === 'OFF' || e.startMinutes === null || e.endMinutes === null ? 'closed' : `${hhmm(e.startMinutes)}–${hhmm(e.endMinutes)}`,
      note: e.note,
    }));
  }
}
