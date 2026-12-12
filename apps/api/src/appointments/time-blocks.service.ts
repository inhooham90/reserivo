import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  BLOCKING_STATUSES,
  localToUtc,
  utcToLocal,
  type CreateTimeBlockInput,
  type TimeBlock,
  type TimeBlocksQuery,
} from '@reserivo/shared';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertCanManageMember, isManager } from '../tenancy/access.js';
import type { TenantContext } from '../tenancy/tenant.types.js';

/**
 * Time a team member blocks out within a working day. A block is busy time:
 * the slot engine never offers it (SlotsService), and a staff booking or move
 * into it is refused (`assertNotBlocked`). It is kept apart from appointments
 * so it never touches clients, emails, reminders or the CRM.
 *
 * Who: the same rule as appointments, managers for anyone, others for
 * themselves. A non-manager only ever receives their own blocks, because a
 * note like "doctor" is personal.
 */
@Injectable()
export class TimeBlocksService {
  constructor(private readonly prisma: PrismaService) {}

  async list(tenant: TenantContext, query: TimeBlocksQuery): Promise<TimeBlock[]> {
    const manager = isManager(tenant);
    // A site admin looking in holds no membership here, so has no blocks of their own.
    if (!manager && !tenant.membership) return [];
    const tz = await this.timezone(tenant.salonId);
    const rows = await this.prisma.timeBlock.findMany({
      where: {
        salonId: tenant.salonId,
        ...(manager ? {} : { designerId: tenant.membership!.id }),
        startAt: { lt: localToUtc(query.to, 1440, tz) },
        endAt: { gt: localToUtc(query.from, 0, tz) },
      },
      orderBy: { startAt: 'asc' },
    });
    return rows.map(toView);
  }

  async create(tenant: TenantContext, input: CreateTimeBlockInput, userId: string): Promise<TimeBlock> {
    const { startAt, endAt } = await this.check(tenant, input);
    const row = await this.prisma.timeBlock.create({
      data: {
        salonId: tenant.salonId,
        designerId: input.designerId,
        startAt,
        endAt,
        note: input.note || null,
        createdByUserId: userId,
      },
    });
    return toView(row);
  }

  /**
   * Everything that would refuse this block, without saving it: Mona runs it
   * when proposing, so a refusal comes back before the card is shown. Returns
   * the member (for the card) and the instants.
   */
  async check(tenant: TenantContext, input: CreateTimeBlockInput) {
    assertCanManageMember(tenant, input.designerId);
    const member = await this.prisma.salonMembership.findFirst({
      where: { id: input.designerId, salonId: tenant.salonId, status: 'ACTIVE', roles: { has: 'DESIGNER' } },
      select: { id: true, displayName: true },
    });
    if (!member) throw new NotFoundException('That member does not take appointments');

    const startAt = new Date(input.startAt);
    const endAt = new Date(input.endAt);
    if (endAt <= new Date()) throw new BadRequestException('That time has already passed');
    // A block is within one day. Days away are a day off under Hours.
    const tz = await this.timezone(tenant.salonId);
    if (utcToLocal(startAt, tz).date !== utcToLocal(new Date(endAt.getTime() - 1), tz).date) {
      throw new BadRequestException('A block has to start and end on the same day. For whole days off, use Hours.');
    }

    // Laying a block over booked clients would leave them booked with nobody.
    const clashing = await this.prisma.appointment.count({
      where: {
        designerId: input.designerId,
        status: { in: [...BLOCKING_STATUSES] },
        startAt: { lt: endAt },
        blockEndAt: { gt: startAt },
      },
    });
    if (clashing > 0) {
      throw new ConflictException(
        clashing === 1
          ? `${member.displayName} has an appointment in that time. Move or cancel it first.`
          : `${member.displayName} has ${clashing} appointments in that time. Move or cancel them first.`,
      );
    }
    return { member, startAt, endAt };
  }

  /** One block, if this person may see it (the same rule as the list). */
  async findVisible(tenant: TenantContext, id: string): Promise<TimeBlock & { designerName: string }> {
    const row = await this.prisma.timeBlock.findFirst({
      where: { id, salonId: tenant.salonId },
      include: { designer: { select: { displayName: true } } },
    });
    if (!row || (!isManager(tenant) && row.designerId !== tenant.membership?.id)) throw new NotFoundException('Block not found');
    return { ...toView(row), designerName: row.designer.displayName };
  }


  async remove(tenant: TenantContext, id: string): Promise<void> {
    // Someone else's block is a 404 to a non-manager, who never sees it listed either.
    await this.findVisible(tenant, id);
    await this.prisma.timeBlock.delete({ where: { id } });
  }

  /** Refuses a staff booking or move that would run into blocked time. */
  async assertNotBlocked(designerId: string, startAt: Date, blockEndAt: Date): Promise<void> {
    const block = await this.prisma.timeBlock.findFirst({
      where: { designerId, startAt: { lt: blockEndAt }, endAt: { gt: startAt } },
      select: { id: true },
    });
    if (block) throw new ConflictException('That time is blocked out. Remove the block first, or choose another time.');
  }

  private async timezone(salonId: string): Promise<string> {
    const salon = await this.prisma.salon.findUniqueOrThrow({ where: { id: salonId }, select: { timezone: true } });
    return salon.timezone;
  }
}

function toView(r: { id: string; designerId: string; startAt: Date; endAt: Date; note: string | null; createdAt: Date }): TimeBlock {
  return {
    id: r.id,
    designerId: r.designerId,
    startAt: r.startAt.toISOString(),
    endAt: r.endAt.toISOString(),
    note: r.note,
    createdAt: r.createdAt.toISOString(),
  };
}
