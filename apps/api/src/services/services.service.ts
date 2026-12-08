import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  depositProblem,
  assertDoubleBookingAllowed,
  BLOCKING_STATUSES,
  canAllowDoubleBooking,
  MENU_ITEM_FIELDS,
  serviceNameKey,
  type CreateMenuItemsInput,
  type CreateServiceInput,
  type CreateServicesInput,
  type DepositType,
  type MenuItem,
  type Service,
  type UpdateMenuItemInput,
  type UpdateServiceInput,
} from '@reserivo/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { MembersService } from '../members/members.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertCanManageMember, assertManager, isManager } from '../tenancy/access.js';
import type { TenantContext } from '../tenancy/tenant.types.js';

type Tx = Prisma.TransactionClient;

/** The menu item's columns that every copy carries. */
type ItemShared = {
  name: string;
  priceFrom: boolean;
  category: string | null;
  description: string | null;
  allowsDoubleBooking: boolean;
  depositType: DepositType;
  depositValue: number | null;
};

/** What a new item needs, whichever door it came in by (the menu, or a manager naming a new service). */
type NewItem = ItemShared & { defaultPriceCents: number; defaultDurationMin: number; defaultBufferMin: number };

const MENU_ONLY = 'Only a manager can add a service to the business menu. Ask one to add it, then add it to yours.';

/**
 * The business menu and each team member's offerings of it.
 *
 * A manager owns the menu (MenuItem): name, category, description, deposit
 * and double booking. A team member owns only their offering (Service): price,
 * duration, buffer, active, order. The item's fields are copied onto every
 * offering in the same transaction as any change, so everything that reads a
 * Service (booking, appointments, emails, Mona) keeps reading one row.
 *
 * Services can still be created by name, the way they always were: a name
 * that matches an item (case and spacing ignored) adds that item; a new name
 * creates the item too, which only a manager may do.
 */
@Injectable()
export class ServicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly members: MembersService,
  ) {}

  // ── Offerings ────────────────────────────────────────────────────────────

  async list(tenant: TenantContext, designerId?: string): Promise<Service[]> {
    const rows = await this.prisma.service.findMany({
      where: { salonId: tenant.salonId, ...(designerId ? { designerId } : {}) },
      orderBy: [{ designerId: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    });
    return rows.map(this.toService);
  }

  /** Designers add for themselves; managers may name any active member. */
  async create(tenant: TenantContext, input: CreateServiceInput): Promise<Service> {
    const designerId = await this.owner(tenant, input.designerId);
    const { designerId: _ignored, ...rest } = input;
    const row = await this.prisma.$transaction(async (tx) => {
      const item = await this.itemByName(tx, tenant, rest.name, {
        name: rest.name,
        priceFrom: rest.priceFrom,
        category: rest.category ?? null,
        description: rest.description ?? null,
        allowsDoubleBooking: rest.allowsDoubleBooking,
        depositType: rest.depositType,
        depositValue: rest.depositType === 'NONE' ? null : (rest.depositValue ?? null),
        defaultPriceCents: rest.priceCents,
        defaultDurationMin: rest.durationMin,
        defaultBufferMin: rest.bufferMin ?? 0,
      });
      const last = await tx.service.aggregate({ where: { designerId }, _max: { sortOrder: true } });
      return this.offer(tx, tenant.salonId, designerId, item, { ...rest, sortOrder: (last._max.sortOrder ?? -1) + 1 });
    });
    return this.toService(row);
  }

  /**
   * A whole list at once, from the guided setup: all of it or none of it. The
   * rows go in after the member's existing services, in the order given.
   */
  async createMany(tenant: TenantContext, input: CreateServicesInput): Promise<Service[]> {
    const designerId = await this.owner(tenant, input.designerId);
    const rows = await this.prisma.$transaction(async (tx) => {
      const last = await tx.service.aggregate({ where: { designerId }, _max: { sortOrder: true } });
      let order = (last._max.sortOrder ?? -1) + 1;
      const out = [];
      for (const s of input.services) {
        const item = await this.itemByName(tx, tenant, s.name, {
          name: s.name,
          priceFrom: s.priceFrom,
          category: s.category ?? null,
          description: s.description ?? null,
          allowsDoubleBooking: s.allowsDoubleBooking,
          depositType: 'NONE',
          depositValue: null,
          defaultPriceCents: s.priceCents,
          defaultDurationMin: s.durationMin,
          defaultBufferMin: s.bufferMin ?? 0,
        });
        out.push(await this.offer(tx, tenant.salonId, designerId, item, { ...s, sortOrder: order++ }));
      }
      return out;
    });
    return rows.map(this.toService);
  }

  /**
   * A team member changes only their price, duration and buffer. Active is
   * a manager's call. The item's fields
   * (MENU_ITEM_FIELDS) change the menu item, and so every copy of it, which
   * only a manager may do; sent unchanged they are ignored, so a form that
   * posts back what it loaded still works for anyone.
   */
  async update(tenant: TenantContext, id: string, input: UpdateServiceInput): Promise<Service> {
    const existing = await this.findInSalon(tenant.salonId, id);
    assertCanManageMember(tenant, existing.designerId);

    const itemChanges: UpdateMenuItemInput = {};
    for (const key of MENU_ITEM_FIELDS) {
      const value = input[key];
      if (value === undefined || value === existing[key]) continue;
      if (key === 'depositValue' && (input.depositType ?? existing.depositType) === 'NONE') continue;
      (itemChanges as Record<string, unknown>)[key] = value;
    }
    if (input.depositType !== undefined && input.depositType !== existing.depositType && input.depositValue !== undefined) {
      itemChanges.depositValue = input.depositValue;
    }
    // Asked for on a copy too short to have any downtime: refused here, as it always was.
    const durationMin = input.durationMin ?? existing.durationMin;
    // A team member changes their price, duration and buffer; whether it is bookable at all is a manager's call.
    if (input.active !== undefined && input.active !== existing.active && !isManager(tenant)) {
      throw new ForbiddenException('Only a manager can hide or show a service. Remove it from your list if you no longer offer it.');
    }
    if (input.allowsDoubleBooking) {
      const problem = assertDoubleBookingAllowed(durationMin, true);
      if (problem) throw new BadRequestException(problem);
    }

    const row = await this.prisma.$transaction(async (tx) => {
      let item = await tx.menuItem.findUniqueOrThrow({ where: { id: existing.menuItemId } });
      if (Object.keys(itemChanges).length > 0) {
        if (!isManager(tenant)) throw new ForbiddenException('Only a manager can change the business menu');
        // The price this copy is about to have counts when checking the item's new deposit.
        item = await this.changeItem(tx, tenant, item.id, itemChanges, { serviceId: id, priceCents: input.priceCents });
      }

      const priceCents = input.priceCents ?? existing.priceCents;
      const problem = depositProblem(priceCents, item.depositType, item.depositValue);
      if (problem) throw new BadRequestException(problem);

      return tx.service.update({
        where: { id },
        data: {
          ...(input.priceCents !== undefined ? { priceCents: input.priceCents } : {}),
          ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
          ...(input.bufferMin !== undefined ? { bufferMin: input.bufferMin } : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          // The item says whether it can be shared; this copy's length says whether it can here.
          allowsDoubleBooking: item.allowsDoubleBooking && canAllowDoubleBooking(durationMin),
        },
      });
    });
    return this.toService(row);
  }

  /**
   * Takes a service off one person's list; the menu item stays. Refused while
   * upcoming appointments reference it: deactivate instead. Past appointments
   * keep their snapshots (FK is SetNull).
   */
  async remove(tenant: TenantContext, id: string): Promise<void> {
    const existing = await this.findInSalon(tenant.salonId, id);
    assertCanManageMember(tenant, existing.designerId);
    const upcoming = await this.upcoming({ serviceId: id });
    if (upcoming > 0) {
      throw new ConflictException(`This service has ${upcoming} upcoming appointment(s). Deactivate it instead.`);
    }
    await this.prisma.service.delete({ where: { id } });
  }

  /**
   * What create/createMany would refuse about these names, asked before
   * anything is written: Mona checks here before showing a card to confirm.
   */
  async assertCanOffer(tenant: TenantContext, designerId: string, names: string[]): Promise<void> {
    const keys = names.map(serviceNameKey);
    const [items, offered] = await Promise.all([
      this.prisma.menuItem.findMany({ where: { salonId: tenant.salonId, nameKey: { in: keys } }, select: { nameKey: true, name: true } }),
      this.prisma.service.findMany({ where: { designerId, menuItem: { nameKey: { in: keys } } }, select: { name: true } }),
    ]);
    if (offered.length > 0) throw new ConflictException(`${offered[0].name} is already on this team member’s list`);
    const known = new Set(items.map((i) => i.nameKey));
    if (!isManager(tenant) && keys.some((k) => !known.has(k))) throw new ForbiddenException(MENU_ONLY);
  }

  // ── The menu ─────────────────────────────────────────────────────────────

  /** Every team member may read the menu: it is what they choose from. */
  async listMenu(tenant: TenantContext): Promise<MenuItem[]> {
    const rows = await this.prisma.menuItem.findMany({
      where: { salonId: tenant.salonId },
      include: { services: { select: { designerId: true } } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return rows.map(this.toMenuItem);
  }

  /** New items, and optionally the same items offered to one team member at the defaults. */
  async createMenuItems(tenant: TenantContext, input: CreateMenuItemsInput): Promise<MenuItem[]> {
    assertManager(tenant);
    const designerId = input.offerTo ? await this.owner(tenant, input.offerTo) : null;
    const ids = await this.prisma.$transaction(async (tx) => {
      const last = await tx.menuItem.aggregate({ where: { salonId: tenant.salonId }, _max: { sortOrder: true } });
      let order = (last._max.sortOrder ?? -1) + 1;
      const lastOffer = designerId ? await tx.service.aggregate({ where: { designerId }, _max: { sortOrder: true } }) : null;
      let offerOrder = (lastOffer?._max.sortOrder ?? -1) + 1;
      const out: string[] = [];
      for (const i of input.items) {
        const key = serviceNameKey(i.name);
        if (await tx.menuItem.findUnique({ where: { salonId_nameKey: { salonId: tenant.salonId, nameKey: key } } })) {
          throw new ConflictException(`“${i.name.trim()}” is already on the menu`);
        }
        const item = await tx.menuItem.create({
          data: { ...this.newItemData(i), salonId: tenant.salonId, nameKey: key, sortOrder: order++ },
        });
        if (designerId) {
          await this.offer(tx, tenant.salonId, designerId, item, {
            priceCents: i.defaultPriceCents,
            durationMin: i.defaultDurationMin,
            bufferMin: i.defaultBufferMin,
            sortOrder: offerOrder++,
          });
        }
        out.push(item.id);
      }
      return out;
    });
    const all = await this.listMenu(tenant);
    return all.filter((m) => ids.includes(m.id));
  }

  async updateMenuItem(tenant: TenantContext, id: string, input: UpdateMenuItemInput): Promise<MenuItem> {
    assertManager(tenant);
    await this.prisma.$transaction((tx) => this.changeItem(tx, tenant, id, input));
    const item = (await this.listMenu(tenant)).find((m) => m.id === id);
    if (!item) throw new NotFoundException('Service not found');
    return item;
  }

  /** Off the menu, and off everyone's list with it. Refused while any of it is booked ahead. */
  async removeMenuItem(tenant: TenantContext, id: string): Promise<void> {
    assertManager(tenant);
    const item = await this.prisma.menuItem.findFirst({ where: { id, salonId: tenant.salonId } });
    if (!item) throw new NotFoundException('Service not found');
    const upcoming = await this.upcoming({ service: { menuItemId: id } });
    if (upcoming > 0) {
      throw new ConflictException(`${item.name} has ${upcoming} upcoming appointment(s). Hide it from team members’ lists instead.`);
    }
    await this.prisma.menuItem.delete({ where: { id } });
  }

  // ── Internals ────────────────────────────────────────────────────────────

  /** The team member a service is for: the caller unless a manager names someone. They must take appointments. */
  private async owner(tenant: TenantContext, named: string | undefined): Promise<string> {
    const designerId = named ?? tenant.membership?.id;
    if (!designerId) throw new BadRequestException('designerId is required');
    assertCanManageMember(tenant, designerId);
    await this.members.findDesigner(tenant.salonId, designerId);
    return designerId;
  }

  /** The item a name refers to, created from `fresh` when there is none and the caller is a manager. */
  private async itemByName(tx: Tx, tenant: TenantContext, name: string, fresh: NewItem) {
    const nameKey = serviceNameKey(name);
    const found = await tx.menuItem.findUnique({ where: { salonId_nameKey: { salonId: tenant.salonId, nameKey } } });
    if (found) return found;
    if (!isManager(tenant)) throw new ForbiddenException(MENU_ONLY);
    const last = await tx.menuItem.aggregate({ where: { salonId: tenant.salonId }, _max: { sortOrder: true } });
    return tx.menuItem.create({
      data: { ...this.newItemData(fresh), salonId: tenant.salonId, nameKey, sortOrder: (last._max.sortOrder ?? -1) + 1 },
    });
  }

  private newItemData(i: Omit<NewItem, 'category' | 'description'> & { category?: string | null; description?: string | null }) {
    return {
      name: i.name.trim(),
      priceFrom: i.priceFrom,
      category: i.category ?? null,
      description: i.description ?? null,
      defaultPriceCents: i.defaultPriceCents,
      defaultDurationMin: i.defaultDurationMin,
      defaultBufferMin: i.defaultBufferMin,
      allowsDoubleBooking: i.allowsDoubleBooking,
      depositType: i.depositType,
      depositValue: i.depositType === 'NONE' ? null : i.depositValue,
    };
  }

  /** One team member's copy of an item, carrying the item's fields. Each person offers an item once. */
  private async offer(
    tx: Tx,
    salonId: string,
    designerId: string,
    item: ItemShared & { id: string; defaultBufferMin: number },
    own: { priceCents: number; durationMin: number; bufferMin?: number; active?: boolean; sortOrder: number },
  ) {
    if (await tx.service.findFirst({ where: { designerId, menuItemId: item.id }, select: { id: true } })) {
      throw new ConflictException(`${item.name} is already on this team member’s list`);
    }
    const problem = depositProblem(own.priceCents, item.depositType, item.depositValue);
    if (problem) throw new BadRequestException(`${item.name}: ${problem}`);
    return tx.service.create({
      data: {
        salonId,
        designerId,
        menuItemId: item.id,
        name: item.name,
        priceFrom: item.priceFrom,
        category: item.category,
        description: item.description,
        depositType: item.depositType,
        depositValue: item.depositValue,
        allowsDoubleBooking: item.allowsDoubleBooking && canAllowDoubleBooking(own.durationMin),
        priceCents: own.priceCents,
        durationMin: own.durationMin,
        // Left out, the buffer is the business's starting one.
        bufferMin: own.bufferMin ?? item.defaultBufferMin,
        active: own.active ?? true,
        sortOrder: own.sortOrder,
      },
    });
  }

  /**
   * Changes an item and copies it onto every offering, in the caller's
   * transaction. A deposit has to fit every team member's price, so a fixed
   * amount above someone's price is refused by name. `pending` is a copy whose
   * price is changing in the same request.
   */
  private async changeItem(
    tx: Tx,
    tenant: TenantContext,
    id: string,
    input: UpdateMenuItemInput,
    pending?: { serviceId: string; priceCents?: number },
  ) {
    const item = await tx.menuItem.findFirst({ where: { id, salonId: tenant.salonId } });
    if (!item) throw new NotFoundException('Service not found');

    const depositType = input.depositType ?? item.depositType;
    const depositValue = depositType === 'NONE' ? null : input.depositValue !== undefined ? input.depositValue : item.depositValue;
    const copies = await tx.service.findMany({
      where: { menuItemId: id },
      select: { id: true, priceCents: true, durationMin: true, designer: { select: { displayName: true } } },
    });
    if (input.depositType !== undefined || input.depositValue !== undefined || input.defaultPriceCents !== undefined) {
      const own = depositProblem(input.defaultPriceCents ?? item.defaultPriceCents, depositType, depositValue);
      if (own) throw new BadRequestException(own);
      for (const c of copies) {
        const price = c.id === pending?.serviceId && pending.priceCents !== undefined ? pending.priceCents : c.priceCents;
        const problem = depositProblem(price, depositType, depositValue);
        if (problem) throw new BadRequestException(`${c.designer.displayName}’s ${item.name}: ${problem}`);
      }
    }

    let nameKey = item.nameKey;
    if (input.name !== undefined) {
      nameKey = serviceNameKey(input.name);
      if (nameKey !== item.nameKey) {
        const taken = await tx.menuItem.findUnique({ where: { salonId_nameKey: { salonId: tenant.salonId, nameKey } } });
        if (taken) throw new ConflictException(`“${input.name.trim()}” is already on the menu`);
      }
    }

    const updated = await tx.menuItem.update({
      where: { id },
      data: {
        ...input,
        ...(input.name !== undefined ? { name: input.name.trim(), nameKey } : {}),
        depositType,
        depositValue,
      },
    });
    const shared = {
      name: updated.name,
      priceFrom: updated.priceFrom,
      category: updated.category,
      description: updated.description,
      depositType: updated.depositType,
      depositValue: updated.depositValue,
    };
    const long = copies.filter((c) => canAllowDoubleBooking(c.durationMin)).map((c) => c.id);
    await tx.service.updateMany({ where: { menuItemId: id, id: { in: long } }, data: { ...shared, allowsDoubleBooking: updated.allowsDoubleBooking } });
    await tx.service.updateMany({ where: { menuItemId: id, id: { notIn: long } }, data: { ...shared, allowsDoubleBooking: false } });
    return updated;
  }

  private upcoming(where: Prisma.AppointmentWhereInput) {
    return this.prisma.appointment.count({
      where: { ...where, status: { in: [...BLOCKING_STATUSES] }, startAt: { gte: new Date() } },
    });
  }

  private async findInSalon(salonId: string, id: string) {
    const row = await this.prisma.service.findFirst({ where: { id, salonId } });
    if (!row) throw new NotFoundException('Service not found');
    return row;
  }

  private toService = (r: {
    id: string;
    salonId: string;
    designerId: string;
    menuItemId: string;
    name: string;
    category: string | null;
    description: string | null;
    priceCents: number;
    priceFrom: boolean;
    durationMin: number;
    bufferMin: number;
    active: boolean;
    allowsDoubleBooking: boolean;
    depositType: DepositType;
    depositValue: number | null;
    sortOrder: number;
    createdAt: Date;
    updatedAt: Date;
  }): Service => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  });

  private toMenuItem = (r: {
    id: string;
    name: string;
    category: string | null;
    description: string | null;
    defaultPriceCents: number;
    priceFrom: boolean;
    defaultDurationMin: number;
    defaultBufferMin: number;
    allowsDoubleBooking: boolean;
    depositType: DepositType;
    depositValue: number | null;
    sortOrder: number;
    services: { designerId: string }[];
  }): MenuItem => ({
    id: r.id,
    name: r.name,
    category: r.category,
    description: r.description,
    defaultPriceCents: r.defaultPriceCents,
    priceFrom: r.priceFrom,
    defaultDurationMin: r.defaultDurationMin,
    defaultBufferMin: r.defaultBufferMin,
    allowsDoubleBooking: r.allowsDoubleBooking,
    depositType: r.depositType,
    depositValue: r.depositValue,
    sortOrder: r.sortOrder,
    offeredBy: r.services.map((s) => s.designerId),
  });
}
