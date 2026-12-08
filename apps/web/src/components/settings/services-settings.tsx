"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
  canAllowDoubleBooking,
  createServiceSchema,
  depositCentsFor,
  DEPOSIT_TYPES,
  DOUBLE_BOOKING_MIN_DURATION_MIN,
  type MenuItem,
  type Service,
} from "@reserivo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, Plus } from "lucide-react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { FieldError } from "@/components/field-error";
import { ServiceSetup } from "@/components/settings/service-setup";
import { SettingsRow, SettingsRows, SettingsSection, Switch } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError } from "@/lib/api";
import { useFormat } from "@/lib/use-format";
import { salonKeys, useSalon } from "@/lib/salon-context";
import { ghostPillSm, outlinePillSm, pillButtonSm, pillInputSm, pillSelectSm } from "@/lib/v3";
import { cn } from "cn";

const priceDollars = z.number().min(0).max(10_000);

/** A team member's own fields. The form works in dollars; the API takes cents. */
const offeringSchema = createServiceSchema.pick({ durationMin: true, bufferMin: true, active: true }).extend({ priceDollars });
type OfferingInput = z.input<typeof offeringSchema>;
type OfferingOutput = z.output<typeof offeringSchema>;

/** A menu item's fields, as a manager edits them. */
const itemSchema = createServiceSchema.pick({ name: true, category: true, description: true, durationMin: true, allowsDoubleBooking: true, depositType: true, priceFrom: true }).extend({
  bufferMin: z.number().int().min(0).max(120).multipleOf(5),
  priceDollars,
  /** Dollars for a fixed deposit, a percentage for PERCENT. Empty (NaN) when off. */
  depositAmount: z.preprocess((v) => (typeof v === "number" && Number.isNaN(v) ? undefined : v), z.number().min(0).max(10_000).optional()),
});
type ItemInput = z.input<typeof itemSchema>;
type ItemOutput = z.output<typeof itemSchema>;

const chip = "inline-flex h-6 items-center rounded-full border border-border px-2.5 text-xs font-medium";

type Setup = { for: "person" } | { for: "menu" } | null;

/**
 * Two levels. The business menu (managers) says what the business offers:
 * name, description, deposit, double booking. Each team member's list is the
 * menu items they actually do, at their own price and duration.
 */
export default function ServicesSettings() {
  const { salon, members, me, isManager } = useSalon();
  const t = useTranslations("settings.services");
  const settings = useTranslations("settings");
  const common = useTranslations("common");
  const designers = members.filter((m) => m.roles.includes("DESIGNER"));
  const [designerId, setDesignerId] = useState<string>(me && me.roles.includes("DESIGNER") ? me.id : (designers[0]?.id ?? ""));
  const [editing, setEditing] = useState<Service | null>(null);
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [setup, setSetup] = useState<Setup>(null);
  const [added, setAdded] = useState<{ n: number; to: "person" | "menu" } | null>(null);
  const queryClient = useQueryClient();

  const services = useQuery({
    queryKey: salonKeys.services(salon.id),
    queryFn: () => api<Service[]>(`/salons/${salon.id}/services`),
  });
  const menu = useQuery({
    queryKey: salonKeys.menu(salon.id),
    queryFn: () => api<MenuItem[]>(`/salons/${salon.id}/menu`),
  });
  // The menu key sits under the services key, so this refreshes both.
  const invalidate = () => queryClient.invalidateQueries({ queryKey: salonKeys.services(salon.id) });

  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/salons/${salon.id}/services/${id}`, { method: "DELETE" }),
    onSuccess: invalidate,
  });

  const mine = services.data?.filter((s) => s.designerId === designerId) ?? [];
  const canEdit = isManager || me?.id === designerId;
  const selected = designers.find((m) => m.id === designerId);
  const memberName = (id: string) => members.find((m) => m.id === id)?.displayName ?? "";
  const itemOf = (s: Service) => menu.data?.find((m) => m.id === s.menuItemId);

  if (designers.length === 0 && !isManager) return <p className="text-sm text-muted-foreground">{settings("noDesigners")}</p>;

  const reset = () => {
    setEditing(null);
    setEditingItem(null);
    setAdded(null);
  };
  const start = (s: Setup) => {
    reset();
    setSetup(s);
  };

  if (setup && services.data && menu.data) {
    const forPerson = setup.for === "person";
    return (
      <ServiceSetup
        key={forPerson ? designerId : "menu"}
        salonId={salon.id}
        designerId={forPerson ? designerId : null}
        existing={forPerson ? mine : []}
        menu={menu.data}
        canCreate={isManager}
        onCancel={() => setSetup(null)}
        onDone={(n) => {
          setSetup(null);
          setAdded({ n, to: setup.for });
          void invalidate();
        }}
      />
    );
  }

  const addButton = canEdit && !editing && (
    <Button className={pillButtonSm} onClick={() => start({ for: "person" })}>
      <Plus aria-hidden />
      {t("add")}
    </Button>
  );

  return (
    <div className="grid gap-10">
      {designers.length === 0 ? (
        <p className="text-sm text-muted-foreground">{settings("noDesigners")}</p>
      ) : (
        <SettingsSection
          title={selected ? t("forDesigner", { name: selected.displayName }) : t("title")}
          action={
            <div className="flex flex-wrap items-center gap-2">
              {isManager && designers.length > 1 && (
                <select
                  aria-label={t("designer")}
                  className={pillSelectSm}
                  value={designerId}
                  onChange={(e) => {
                    setDesignerId(e.target.value);
                    reset();
                  }}
                >
                  {designers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              )}
              {mine.length > 0 && addButton}
            </div>
          }
        >
          {added?.to === "person" && <Added>{t("added", { count: added.n })}</Added>}

          {editing && (
            <OfferingForm
              key={editing.id}
              salonId={salon.id}
              service={editing}
              canHide={isManager}
              onEditItem={
                isManager && itemOf(editing)
                  ? () => {
                      setEditingItem(itemOf(editing)!);
                      setEditing(null);
                    }
                  : undefined
              }
              onDone={() => {
                setEditing(null);
                void invalidate();
              }}
              onCancel={() => setEditing(null)}
            />
          )}

          {services.isPending && <p className="text-sm text-muted-foreground">{common("loading")}</p>}

          {services.data && mine.length === 0 && !editing && (
            // DESIGN.md: Mona the doctor holds the Services empty state, on butter.
            <div className="grid items-center gap-x-8 gap-y-3 rounded-lg bg-butter p-6 md:grid-cols-[160px_minmax(0,1fr)] md:p-8">
              <Image src="/images/mona-doctor.png" alt="" width={511} height={720} className="h-auto w-[120px] md:row-span-3 md:w-[160px]" />
              <h4 className="text-base font-semibold">{t("emptyTitle")}</h4>
              <p className="max-w-[46ch] text-sm text-body">{isManager || (menu.data?.length ?? 0) > 0 ? t("emptyBody") : t("emptyBodyNoMenu")}</p>
              {canEdit && (isManager || (menu.data?.length ?? 0) > 0) && (
                <Button className={cn(pillButtonSm, "justify-self-start")} onClick={() => start({ for: "person" })}>
                  <Plus aria-hidden />
                  {t("setUp")}
                </Button>
              )}
            </div>
          )}

          {mine.length > 0 && (
            <SettingsRows>
              {mine.map((s) => (
                <div key={s.id} className={cn("flex flex-wrap items-center gap-4 px-4 py-4 md:px-6", !s.active && "text-muted-foreground")}>
                  <ServiceSummary service={s} />
                  {canEdit && (
                    <div className="flex shrink-0 gap-2">
                      <Button
                        variant="outline"
                        className={outlinePillSm}
                        onClick={() => {
                          reset();
                          setEditing(s);
                        }}
                      >
                        {t("edit")}
                      </Button>
                      <Button
                        variant="ghost"
                        className={cn(ghostPillSm, "text-destructive")}
                        disabled={remove.isPending}
                        onClick={() => {
                          if (confirm(t("confirmRemove", { name: s.name, person: memberName(s.designerId) }))) remove.mutate(s.id);
                        }}
                      >
                        {t("remove")}
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </SettingsRows>
          )}
          <FieldError message={remove.error instanceof ApiError ? remove.error.message : undefined} />
        </SettingsSection>
      )}

      {isManager && (
        <BusinessMenu
          salonId={salon.id}
          items={menu.data}
          added={added?.to === "menu" ? added.n : null}
          editing={editingItem}
          onEdit={(m) => {
            reset();
            setEditingItem(m);
          }}
          onAdd={() => start({ for: "menu" })}
          onDone={() => {
            setEditingItem(null);
            void invalidate();
          }}
          onCancel={() => setEditingItem(null)}
          memberName={memberName}
        />
      )}
    </div>
  );
}

/** "Starting at": the price is the least it costs, e.g. a perm on long hair costs more. */
export function PriceFromCheckbox(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const t = useTranslations("settings.services");
  const f = useFormat();
  return (
    <label data-component="PriceFromCheckbox" className="flex items-start gap-2.5 text-sm">
      <input type="checkbox" className="mt-0.5 size-4 accent-foreground" {...props} />
      <span>
        <span className="font-medium">{t("priceFrom")}</span>
        <span className="block text-muted-foreground">{t("priceFromHint", { price: f.servicePrice(12000, true) })}</span>
      </span>
    </label>
  );
}

function Added({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 rounded-lg bg-lavender px-4 py-3 text-sm font-medium">
      <CircleCheck aria-hidden className="size-[18px] shrink-0" />
      {children}
    </p>
  );
}

function ServiceSummary({ service: s }: { service: Service }) {
  const t = useTranslations("settings.services");
  const f = useFormat();
  return (
    <div className="min-w-0 flex-1">
      <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
        {s.name}
        {!s.active && <span className={chip}>{t("hidden")}</span>}
        {s.allowsDoubleBooking && <span className={chip}>{t("doubleBooking")}</span>}
        {s.depositType !== "NONE" && (
          <span className={chip}>{t("depositChip", { amount: f.cents(depositCentsFor(s.priceCents, s.depositType, s.depositValue) ?? 0) })}</span>
        )}
      </p>
      <p className="mt-0.5 text-sm text-muted-foreground tabular-nums">
        {f.servicePrice(s.priceCents, s.priceFrom)} · {f.duration(s.durationMin)}
        {s.bufferMin ? ` ${t("buffer", { duration: f.duration(s.bufferMin) })}` : ""}
        {s.category ? ` · ${s.category}` : ""}
      </p>
    </div>
  );
}

/** The business menu, for managers: every item, who offers it, and the item's own fields. */
function BusinessMenu({
  salonId,
  items,
  added,
  editing,
  onEdit,
  onAdd,
  onDone,
  onCancel,
  memberName,
}: {
  salonId: string;
  items: MenuItem[] | undefined;
  added: number | null;
  editing: MenuItem | null;
  onEdit: (m: MenuItem) => void;
  onAdd: () => void;
  onDone: () => void;
  onCancel: () => void;
  memberName: (id: string) => string;
}) {
  const t = useTranslations("settings.services");
  const f = useFormat();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/salons/${salonId}/menu/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: salonKeys.services(salonId) }),
  });

  return (
    <div data-component="BusinessMenu">
      <SettingsSection
        title={t("menuTitle")}
        hint={t("menuHint")}
        action={
          <Button variant="outline" className={outlinePillSm} onClick={onAdd}>
            <Plus aria-hidden />
            {t("menuAdd")}
          </Button>
        }
      >
        {added !== null && <Added>{t("menuAdded", { count: added })}</Added>}
        {editing && <MenuItemForm key={editing.id} salonId={salonId} item={editing} memberName={memberName} onDone={onDone} onCancel={onCancel} />}
        {items && items.length === 0 && <p className="text-sm text-muted-foreground">{t("menuEmpty")}</p>}
        {items && items.length > 0 && (
          <SettingsRows>
            {items.map((m) => (
              <div key={m.id} className="flex flex-wrap items-center gap-4 px-4 py-4 md:px-6">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {m.name}
                    {m.allowsDoubleBooking && <span className={chip}>{t("doubleBooking")}</span>}
                    {m.depositType !== "NONE" && (
                      <span className={chip}>
                        {m.depositType === "PERCENT" ? t("depositPercentChip", { percent: m.depositValue ?? 0 }) : t("depositChip", { amount: f.cents(m.depositValue ?? 0) })}
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {m.offeredBy.length > 0 ? t("offeredBy", { names: m.offeredBy.map(memberName).join(", ") }) : t("offeredByNone")}
                    {m.category ? ` · ${m.category}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button variant="outline" className={outlinePillSm} onClick={() => onEdit(m)}>
                    {t("edit")}
                  </Button>
                  <Button
                    variant="ghost"
                    className={cn(ghostPillSm, "text-destructive")}
                    disabled={remove.isPending}
                    onClick={() => {
                      if (confirm(t("confirmDeleteItem", { name: m.name }))) remove.mutate(m.id);
                    }}
                  >
                    {t("delete")}
                  </Button>
                </div>
              </div>
            ))}
          </SettingsRows>
        )}
        <FieldError message={remove.error instanceof ApiError ? remove.error.message : undefined} />
      </SettingsSection>
    </div>
  );
}

/** One team member's own fields for a service. The rest is the menu item's. */
function OfferingForm({
  salonId,
  service,
  canHide,
  onEditItem,
  onDone,
  onCancel,
}: {
  salonId: string;
  service: Service;
  /** Managers may hide a service from the booking page; team members change price, time and buffer only. */
  canHide: boolean;
  /** Managers get a way to the menu item; everyone else reads it. */
  onEditItem?: () => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("settings.services");
  const common = useTranslations("common");
  const form = useForm<OfferingInput, unknown, OfferingOutput>({
    resolver: zodResolver(offeringSchema),
    defaultValues: {
      priceDollars: service.priceCents / 100,
      durationMin: service.durationMin,
      bufferMin: service.bufferMin,
      active: service.active,
    },
  });
  const save = useMutation({
    mutationFn: ({ priceDollars, active, ...rest }: OfferingOutput) =>
      api<Service>(`/salons/${salonId}/services/${service.id}`, {
        method: "PATCH",
        json: { ...rest, ...(canHide ? { active } : {}), priceCents: Math.round(priceDollars * 100) },
      }),
    onSuccess: onDone,
  });
  const err = form.formState.errors;
  const field = "grid gap-2";

  return (
    <form
      method="post"
      onSubmit={form.handleSubmit((v) => save.mutate(v))}
      className="grid gap-5 rounded-lg bg-muted p-4 shadow-[inset_0_0_0_1px_var(--border)] md:p-6"
      noValidate
    >
      <div>
        <h4 className="text-base font-semibold">{service.name}</h4>
        <p className="mt-0.5 text-sm text-body">{t("offeringHint")}</p>
      </div>
      <div className="grid grid-cols-3 gap-4">
        <div className={field}>
          <Label htmlFor="svc-price">{t("price")}</Label>
          <Input id="svc-price" className={cn(pillInputSm, "tabular-nums")} type="number" step="0.01" min="0" {...form.register("priceDollars", { valueAsNumber: true })} />
          <FieldError message={err.priceDollars?.message} />
        </div>
        <div className={field}>
          <Label htmlFor="svc-duration">{t("minutes")}</Label>
          <Input id="svc-duration" className={cn(pillInputSm, "tabular-nums")} type="number" step="5" min="5" {...form.register("durationMin", { valueAsNumber: true })} />
          <FieldError message={err.durationMin?.message} />
        </div>
        <div className={field}>
          <Label htmlFor="svc-buffer">{t("bufferLabel")}</Label>
          <Input id="svc-buffer" className={cn(pillInputSm, "tabular-nums")} type="number" step="5" min="0" {...form.register("bufferMin", { valueAsNumber: true })} />
          <FieldError message={err.bufferMin?.message} />
        </div>
      </div>
      {canHide && (
        <SettingsRows>
          <SettingsRow compact label={t("bookable")} htmlFor="svc-active">
            <Switch id="svc-active" {...form.register("active")} />
          </SettingsRow>
        </SettingsRows>
      )}
      <div className="grid gap-2 rounded-lg bg-card p-4 text-sm">
        <p className="text-muted-foreground">{t("fromMenuNote")}</p>
        {service.description && <p className="text-body">{service.description}</p>}
        {onEditItem && (
          <Button type="button" variant="outline" className={cn(outlinePillSm, "justify-self-start")} onClick={onEditItem}>
            {t("editOnMenu")}
          </Button>
        )}
      </div>
      <FieldError message={save.error instanceof ApiError ? save.error.message : undefined} />
      <div className="flex gap-2">
        <Button type="submit" className={pillButtonSm} disabled={save.isPending}>
          {save.isPending ? t("saving") : t("saveChanges")}
        </Button>
        <Button type="button" variant="ghost" className={ghostPillSm} onClick={onCancel}>
          {common("cancel")}
        </Button>
      </div>
    </form>
  );
}

/** A menu item, for managers. Saved onto every team member's copy of it. */
function MenuItemForm({
  salonId,
  item,
  memberName,
  onDone,
  onCancel,
}: {
  salonId: string;
  item: MenuItem;
  memberName: (id: string) => string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("settings.services");
  const common = useTranslations("common");
  const form = useForm<ItemInput, unknown, ItemOutput>({
    resolver: zodResolver(itemSchema),
    defaultValues: {
      name: item.name,
      category: item.category ?? "",
      description: item.description ?? "",
      priceDollars: item.defaultPriceCents / 100,
      priceFrom: item.priceFrom,
      durationMin: item.defaultDurationMin,
      bufferMin: item.defaultBufferMin,
      allowsDoubleBooking: item.allowsDoubleBooking,
      depositType: item.depositType,
      depositAmount:
        item.depositValue === null ? undefined : item.depositType === "FIXED" ? item.depositValue / 100 : item.depositType === "PERCENT" ? item.depositValue : undefined,
    },
  });

  const save = useMutation({
    mutationFn: (v: ItemOutput) => {
      const amount = v.depositAmount ?? null;
      return api<MenuItem>(`/salons/${salonId}/menu/${item.id}`, {
        method: "PATCH",
        json: {
          name: v.name,
          category: v.category || null,
          description: v.description || null,
          defaultPriceCents: Math.round(v.priceDollars * 100),
          priceFrom: v.priceFrom,
          defaultDurationMin: v.durationMin,
          defaultBufferMin: v.bufferMin,
          allowsDoubleBooking: v.allowsDoubleBooking,
          depositType: v.depositType,
          depositValue: v.depositType === "NONE" || amount === null ? null : v.depositType === "FIXED" ? Math.round(amount * 100) : Math.round(amount),
        },
      });
    },
    onSuccess: onDone,
  });

  const err = form.formState.errors;
  // Sharing only makes sense once a service is long enough to have downtime,
  // so the option follows whatever starting duration is typed in.
  const typedDuration = useWatch({ control: form.control, name: "durationMin" });
  const canShare = canAllowDoubleBooking(Number(typedDuration) || 0);
  const depositType = useWatch({ control: form.control, name: "depositType" });
  const field = "grid gap-2";

  return (
    <form
      method="post"
      data-component="MenuItemForm"
      onSubmit={form.handleSubmit((v) =>
        // The switch is hidden below the threshold, so never send a stale tick.
        save.mutate({ ...v, allowsDoubleBooking: canShare && v.allowsDoubleBooking }),
      )}
      className="grid gap-5 rounded-lg bg-muted p-4 shadow-[inset_0_0_0_1px_var(--border)] md:p-6"
      noValidate
    >
      <div>
        <h4 className="text-base font-semibold">{t("editItemTitle")}</h4>
        <p className="mt-0.5 text-sm text-body">
          {item.offeredBy.length > 0 ? t("itemHint", { names: item.offeredBy.map(memberName).join(", ") }) : t("itemHintNobody")}
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className={field}>
          <Label htmlFor="item-name">{t("name")}</Label>
          <Input id="item-name" className={pillInputSm} aria-invalid={Boolean(err.name)} {...form.register("name")} />
          <FieldError message={err.name?.message} />
        </div>
        <div className={field}>
          <Label htmlFor="item-category">{t("category")}</Label>
          <Input id="item-category" className={pillInputSm} placeholder={t("categoryPlaceholder")} {...form.register("category")} />
        </div>
      </div>
      <div className={field}>
        <Label htmlFor="item-desc">{t("description")}</Label>
        <Textarea id="item-desc" className="rounded-2xl bg-card px-4 py-3" rows={3} {...form.register("description")} />
      </div>
      <fieldset className="grid gap-3">
        <legend className="text-sm font-medium">{t("defaultsLabel")}</legend>
        <p className="-mt-1 text-sm text-muted-foreground">{t("defaultsHint", { min: DOUBLE_BOOKING_MIN_DURATION_MIN })}</p>
        <div className="grid grid-cols-3 gap-4">
          <div className={field}>
            <Label htmlFor="item-price">{t("price")}</Label>
            <Input id="item-price" className={cn(pillInputSm, "tabular-nums")} type="number" step="0.01" min="0" {...form.register("priceDollars", { valueAsNumber: true })} />
            <FieldError message={err.priceDollars?.message} />
          </div>
          <div className={field}>
            <Label htmlFor="item-duration">{t("minutes")}</Label>
            <Input id="item-duration" className={cn(pillInputSm, "tabular-nums")} type="number" step="5" min="5" {...form.register("durationMin", { valueAsNumber: true })} />
            <FieldError message={err.durationMin?.message} />
          </div>
          <div className={field}>
            <Label htmlFor="item-buffer">{t("bufferLabel")}</Label>
            <Input id="item-buffer" className={cn(pillInputSm, "tabular-nums")} type="number" step="5" min="0" {...form.register("bufferMin", { valueAsNumber: true })} />
            <FieldError message={err.bufferMin?.message} />
          </div>
        </div>
        <PriceFromCheckbox {...form.register("priceFrom")} />
      </fieldset>
      {canShare && (
        <SettingsRows>
          <SettingsRow compact label={t("allowDouble")} htmlFor="item-double" description={t("allowDoubleHint")}>
            <Switch id="item-double" {...form.register("allowsDoubleBooking")} />
          </SettingsRow>
        </SettingsRows>
      )}
      <fieldset data-component="ServiceDepositField" className="grid gap-3">
        <legend className="text-sm font-medium">{t("depositLabel")}</legend>
        <p className="-mt-1 text-sm text-muted-foreground">{t("depositHint")}</p>
        <div className="grid grid-cols-2 gap-4">
          <select aria-label={t("depositLabel")} className={pillSelectSm} {...form.register("depositType")}>
            {DEPOSIT_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`depositTypes.${type}`)}
              </option>
            ))}
          </select>
          {depositType !== "NONE" && (
            <div className={field}>
              <Label htmlFor="item-deposit" className="sr-only">
                {depositType === "FIXED" ? t("depositAmountFixed") : t("depositAmountPercent")}
              </Label>
              <Input
                id="item-deposit"
                className={cn(pillInputSm, "tabular-nums")}
                type="number"
                step={depositType === "FIXED" ? "0.01" : "1"}
                min={depositType === "FIXED" ? "0.5" : "1"}
                max={depositType === "PERCENT" ? "100" : undefined}
                placeholder={depositType === "FIXED" ? t("depositAmountFixed") : t("depositAmountPercent")}
                {...form.register("depositAmount", { valueAsNumber: true })}
              />
            </div>
          )}
        </div>
      </fieldset>
      <FieldError message={save.error instanceof ApiError ? save.error.message : undefined} />
      <div className="flex gap-2">
        <Button type="submit" className={pillButtonSm} disabled={save.isPending}>
          {save.isPending ? t("saving") : t("saveChanges")}
        </Button>
        <Button type="button" variant="ghost" className={ghostPillSm} onClick={onCancel}>
          {common("cancel")}
        </Button>
      </div>
    </form>
  );
}
