"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
  canAllowDoubleBooking,
  createServiceSchema,
  depositCentsFor,
  depositProblem,
  DEPOSIT_TYPES,
  DOUBLE_BOOKING_MIN_DURATION_MIN,
  serviceNameKey,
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

/** The form works in dollars; the API takes cents. */
const formSchema = createServiceSchema.omit({ designerId: true, priceCents: true, depositValue: true }).extend({
  priceDollars: z.number().min(0).max(10_000),
  /** Dollars for a fixed deposit, a percentage for PERCENT. Empty (NaN) when off. */
  depositAmount: z.preprocess((v) => (typeof v === "number" && Number.isNaN(v) ? undefined : v), z.number().min(0).max(10_000).optional()),
});
type FormInput = z.input<typeof formSchema>;
type FormOutput = z.output<typeof formSchema>;

const chip = "inline-flex h-6 items-center rounded-full border border-border px-2.5 text-xs font-medium";

export default function ServicesSettings() {
  const { salon, members, me, isManager } = useSalon();
  const f = useFormat();
  const t = useTranslations("settings.services");
  const settings = useTranslations("settings");
  const common = useTranslations("common");
  const designers = members.filter((m) => m.roles.includes("DESIGNER"));
  const [designerId, setDesignerId] = useState<string>(
    me && me.roles.includes("DESIGNER") ? me.id : (designers[0]?.id ?? ""),
  );
  const [editing, setEditing] = useState<Service | null>(null);
  const [setup, setSetup] = useState(false);
  const [added, setAdded] = useState<number | null>(null);
  const queryClient = useQueryClient();

  const services = useQuery({
    queryKey: salonKeys.services(salon.id),
    queryFn: () => api<Service[]>(`/salons/${salon.id}/services`),
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: salonKeys.services(salon.id) });

  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/salons/${salon.id}/services/${id}`, { method: "DELETE" }),
    onSuccess: invalidate,
  });

  const mine = services.data?.filter((s) => s.designerId === designerId) ?? [];
  const canEdit = isManager || me?.id === designerId;
  const selected = designers.find((m) => m.id === designerId);

  if (designers.length === 0) return <p className="text-sm text-muted-foreground">{settings("noDesigners")}</p>;

  const startSetup = () => {
    setEditing(null);
    setAdded(null);
    setSetup(true);
  };

  const addButton = canEdit && !editing && !setup && (
    <Button className={pillButtonSm} onClick={startSetup}>
      <Plus aria-hidden />
      {t("add")}
    </Button>
  );

  if (setup && services.data) {
    return (
      <ServiceSetup
        key={designerId}
        salonId={salon.id}
        designerId={designerId}
        existing={mine}
        allServices={services.data}
        members={members}
        onCancel={() => setSetup(false)}
        onDone={(n) => {
          setSetup(false);
          setAdded(n);
          void invalidate();
        }}
      />
    );
  }

  return (
    <div className="grid gap-8">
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
                  setEditing(null);
                  setAdded(null);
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
        {added !== null && (
          <p role="status" className="flex items-center gap-2 rounded-lg bg-lavender px-4 py-3 text-sm font-medium">
            <CircleCheck aria-hidden className="size-[18px] shrink-0" />
            {t("added", { count: added })}
          </p>
        )}

        {editing && (
          <ServiceForm
            key={editing.id}
            salonId={salon.id}
            service={editing}
            // Managers may change anyone's services, so they are offered the teammates' copies of this one too.
            siblings={
              isManager
                ? (services.data ?? []).filter((s) => s.designerId !== editing.designerId && serviceNameKey(s.name) === serviceNameKey(editing.name))
                : []
            }
            memberName={(id) => members.find((m) => m.id === id)?.displayName ?? ""}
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
            <p className="max-w-[46ch] text-sm text-body">{t("emptyBody")}</p>
            {canEdit && (
              <Button className={cn(pillButtonSm, "justify-self-start")} onClick={startSetup}>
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
                    {f.cents(s.priceCents)} · {f.duration(s.durationMin)}
                    {s.bufferMin ? ` ${t("buffer", { duration: f.duration(s.bufferMin) })}` : ""}
                    {s.category ? ` · ${s.category}` : ""}
                  </p>
                </div>
                {canEdit && (
                  <div className="flex shrink-0 gap-2">
                    <Button
                      variant="outline"
                      className={outlinePillSm}
                      onClick={() => {
                        setAdded(null);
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
                        if (confirm(t("confirmDelete", { name: s.name }))) remove.mutate(s.id);
                      }}
                    >
                      {t("delete")}
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </SettingsRows>
        )}
      </SettingsSection>
    </div>
  );
}

/** Every field of one service. Adding goes through `ServiceSetup`; this is where the rest gets fine-tuned. */
/** A teammate's copy the shared deposit could not be put on, and why (the API's or the shared rule's words). */
type Skipped = { who: string; problem: string };

function ServiceForm({
  salonId,
  service,
  siblings,
  memberName,
  onDone,
  onCancel,
}: {
  salonId: string;
  service: Service;
  /** Teammates' services with the same name: offered the same deposit. Empty for non-managers. */
  siblings: Service[];
  memberName: (membershipId: string) => string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("settings.services");
  const common = useTranslations("common");
  const [applyAll, setApplyAll] = useState(false);
  const [skipped, setSkipped] = useState<Skipped[] | null>(null);
  const form = useForm<FormInput, unknown, FormOutput>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      name: service.name,
      category: service.category ?? "",
      description: service.description ?? "",
      priceDollars: service.priceCents / 100,
      durationMin: service.durationMin,
      bufferMin: service.bufferMin,
      active: service.active,
      allowsDoubleBooking: service.allowsDoubleBooking,
      depositType: service.depositType,
      depositAmount:
        service.depositType === "FIXED" && service.depositValue !== null
          ? service.depositValue / 100
          : service.depositType === "PERCENT" && service.depositValue !== null
            ? service.depositValue
            : undefined,
    },
  });

  const save = useMutation({
    mutationFn: async (v: FormOutput): Promise<Skipped[]> => {
      const { priceDollars, depositAmount, ...rest } = v;
      const amount = depositAmount ?? null;
      const json = {
        ...rest,
        category: rest.category || null,
        description: rest.description || null,
        priceCents: Math.round(priceDollars * 100),
        depositValue:
          rest.depositType === "NONE" || amount === null ? null : rest.depositType === "FIXED" ? Math.round(amount * 100) : Math.round(amount),
      };
      await api<Service>(`/salons/${salonId}/services/${service.id}`, { method: "PATCH", json });
      if (!applyAll) return [];

      // Each copy goes through the ordinary save route, so its own checks apply. A fixed amount
      // can be fine here and too much for a cheaper copy: that one is left as it was and named.
      const left: Skipped[] = [];
      for (const s of siblings) {
        const who = memberName(s.designerId);
        const problem = depositProblem(s.priceCents, json.depositType, json.depositValue);
        if (problem) {
          left.push({ who, problem });
          continue;
        }
        try {
          await api<Service>(`/salons/${salonId}/services/${s.id}`, {
            method: "PATCH",
            json: { depositType: json.depositType, depositValue: json.depositValue },
          });
        } catch (e) {
          left.push({ who, problem: e instanceof ApiError ? e.message : t("applyAllFailed") });
        }
      }
      return left;
    },
    onSuccess: (left) => (left.length ? setSkipped(left) : onDone()),
  });

  const err = form.formState.errors;
  // Sharing only makes sense once a service is long enough to have downtime,
  // so the option follows whatever duration is currently typed in.
  const typedDuration = useWatch({ control: form.control, name: "durationMin" });
  const canShare = canAllowDoubleBooking(Number(typedDuration) || 0);
  const depositType = useWatch({ control: form.control, name: "depositType" });
  const field = "grid gap-2";

  return (
    <form method="post"
      onSubmit={form.handleSubmit((v) =>
        // The switch is hidden below the threshold, so never send a stale tick.
        save.mutate({ ...v, allowsDoubleBooking: canShare && v.allowsDoubleBooking }),
      )}
      className="grid gap-5 rounded-lg bg-muted p-4 shadow-[inset_0_0_0_1px_var(--border)] md:p-6"
      noValidate
    >
      <div>
        <h4 className="text-base font-semibold">{t("editTitle")}</h4>
        <p className="mt-0.5 text-sm text-body">{t("formHint", { min: DOUBLE_BOOKING_MIN_DURATION_MIN })}</p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className={field}>
          <Label htmlFor="svc-name">{t("name")}</Label>
          <Input id="svc-name" className={pillInputSm} aria-invalid={Boolean(err.name)} {...form.register("name")} />
          <FieldError message={err.name?.message} />
        </div>
        <div className={field}>
          <Label htmlFor="svc-category">{t("category")}</Label>
          <Input id="svc-category" className={pillInputSm} placeholder={t("categoryPlaceholder")} {...form.register("category")} />
        </div>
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
      <div className={field}>
        <Label htmlFor="svc-desc">{t("description")}</Label>
        <Textarea id="svc-desc" className="rounded-2xl bg-card px-4 py-3" rows={3} {...form.register("description")} />
      </div>
      <SettingsRows>
        <SettingsRow compact label={t("bookable")} htmlFor="svc-active">
          <Switch id="svc-active" {...form.register("active")} />
        </SettingsRow>
        {canShare && (
          <SettingsRow compact label={t("allowDouble")} htmlFor="svc-double" description={t("allowDoubleHint")}>
            <Switch id="svc-double" {...form.register("allowsDoubleBooking")} />
          </SettingsRow>
        )}
      </SettingsRows>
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
              <Label htmlFor="svc-deposit" className="sr-only">
                {depositType === "FIXED" ? t("depositAmountFixed") : t("depositAmountPercent")}
              </Label>
              <Input
                id="svc-deposit"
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
        {siblings.length > 0 && (
          <label data-component="ApplyDepositToAll" className="flex items-start gap-2.5 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-foreground" checked={applyAll} onChange={(e) => setApplyAll(e.target.checked)} />
            <span>
              {t("applyAll", { service: service.name, count: siblings.length })}
              <span className="block text-muted-foreground">{siblings.map((s) => memberName(s.designerId)).join(", ")}</span>
            </span>
          </label>
        )}
      </fieldset>
      <FieldError message={save.error instanceof ApiError ? save.error.message : undefined} />
      {skipped && (
        <div role="status" className="grid gap-2 rounded-lg bg-butter p-4 text-sm">
          <p className="font-medium">{t("applyAllPartial")}</p>
          <ul className="grid gap-1">
            {skipped.map((s) => (
              <li key={s.who}>{t("applyAllSkipped", { who: s.who, problem: s.problem })}</li>
            ))}
          </ul>
          <Button type="button" className={cn(pillButtonSm, "justify-self-start")} onClick={onDone}>
            {t("applyAllDone")}
          </Button>
        </div>
      )}
      <div className={cn("flex gap-2", skipped && "hidden")}>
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
