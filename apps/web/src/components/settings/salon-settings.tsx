"use client";

import { updateSalonSchema, type Salon, type UpdateSalonInput } from "@reserivo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { FieldError } from "@/components/field-error";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { SettingsRow, SettingsRows, SettingsSection, Switch, WithUnit } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AddressFields, isBlankAddress, type AddressDraft } from "@/components/address-fields";
import { api, ApiError } from "@/lib/api";
import { salonKeys, useSalon } from "@/lib/salon-context";
import { ghostPillSm, pillButtonSm, pillInputSm, pillSelectSm } from "@/lib/v3";
import { cn } from "cn";

/** At most three may be picked; the shared schema enforces the same. */
const REMINDER_CHOICES = [48, 24, 2] as const;

type Form = Pick<
  Salon,
  "name" | "timezone" | "slotIntervalMin" | "leadTimeMin" | "maxAdvanceDays" | "cancelWindowHours" | "reminderHoursBefore"
> & {
  // Edited as text; the shared schema turns an emptied field back into null.
  phone: string;
  address: AddressDraft;
};

const fromSalon = (s: Salon): Form => ({
  name: s.name,
  timezone: s.timezone,
  phone: s.phone ?? "",
  address: {
    line: s.addressParts.line ?? "",
    city: s.addressParts.city ?? "",
    state: s.addressParts.state ?? "",
    zip: s.addressParts.zip ?? "",
  },
  slotIntervalMin: s.slotIntervalMin,
  leadTimeMin: s.leadTimeMin,
  maxAdvanceDays: s.maxAdvanceDays,
  cancelWindowHours: s.cancelWindowHours,
  reminderHoursBefore: s.reminderHoursBefore,
});

/** Salon identity, booking policies and reminders. Managers only; others see the values read-only. */
export default function SalonSettings() {
  const { salon, isManager } = useSalon();
  const { close, footer } = useSettingsDialog();
  const t = useTranslations("settings.salon");
  const dialog = useTranslations("settings.dialog");
  const common = useTranslations("common");
  const reminderLabel = (hours: number) =>
    hours < 24 ? t("reminderHours", { hours }) : t("reminderDays", { days: hours / 24 });
  const queryClient = useQueryClient();
  const timezones = useMemo(() => Intl.supportedValuesOf("timeZone"), []);

  const [form, setForm] = useState<Form>(() => fromSalon(salon));
  const [error, setError] = useState<string | null>(null);
  const [addressErrors, setAddressErrors] = useState<Partial<Record<keyof AddressDraft, string>>>({});
  const original = fromSalon(salon);
  const dirty = JSON.stringify(form) !== JSON.stringify(original);
  // Sent only when edited: an address saved before it was split into parts has
  // no city, state or ZIP, and must not block saving everything else.
  const addressDirty = JSON.stringify(form.address) !== JSON.stringify(original.address);

  const save = useMutation({
    mutationFn: (input: UpdateSalonInput) => api<Salon>(`/salons/${salon.id}`, { method: "PATCH", json: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: salonKeys.salon(salon.id) });
      void queryClient.invalidateQueries({ queryKey: ["salons", "mine"] });
    },
  });

  const submit = () => {
    setError(null);
    setAddressErrors({});
    const { address, ...rest } = form;
    const input = addressDirty ? { ...rest, address: isBlankAddress(address) ? null : address } : rest;
    const parsed = updateSalonSchema.safeParse(input);
    if (!parsed.success) {
      // Address problems go under their own fields; anything else in the footer.
      const byPart: Partial<Record<keyof AddressDraft, string>> = {};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === "address" && typeof issue.path[1] === "string") {
          byPart[issue.path[1] as keyof AddressDraft] ??= issue.message;
        }
      }
      setAddressErrors(byPart);
      const other = parsed.error.issues.find((i) => i.path[0] !== "address");
      setError(other ? `${other.path.join(".")}: ${other.message}` : t("addressInvalid"));
      return;
    }
    save.mutate(parsed.data);
  };

  const num = (key: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    save.reset();
    setForm({ ...form, [key]: e.target.valueAsNumber });
  };
  const set = (patch: Partial<Form>) => {
    save.reset();
    setForm({ ...form, ...patch });
  };
  const numberInput = cn(pillInputSm, "text-right tabular-nums");

  const status = save.isPending
    ? t("saving")
    : dirty
      ? dialog("unsaved")
      : save.isSuccess
        ? t("saved")
        : null;

  return (
    <div className="grid gap-8">
      <SettingsSection title={t("title")} hint={t("linkStays", { slug: salon.slug })}>
        <SettingsRows>
          <SettingsRow label={t("name")} htmlFor="st-name">
            <Input id="st-name" className={pillInputSm} value={form.name} disabled={!isManager} onChange={(e) => set({ name: e.target.value })} />
          </SettingsRow>
          <SettingsRow label={t("timezone")} htmlFor="st-tz" description={t("timezoneHint")}>
            <select
              id="st-tz"
              className={cn(pillSelectSm, "w-full")}
              value={form.timezone}
              disabled={!isManager}
              onChange={(e) => set({ timezone: e.target.value })}
            >
              {timezones.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </SettingsRow>
        </SettingsRows>
      </SettingsSection>

      {/* Anchor for the setup guide's contact step. */}
      <div id="guide-contact" className="scroll-mt-48 md:scroll-mt-36">
        <SettingsSection title={t("contactTitle")} hint={t("contactHint")}>
          <SettingsRows>
            <SettingsRow label={t("phone")} htmlFor="st-phone" description={t("phoneHint")}>
              <Input
                id="st-phone"
                type="tel"
                autoComplete="tel"
                className={pillInputSm}
                value={form.phone}
                disabled={!isManager}
                onChange={(e) => set({ phone: e.target.value })}
              />
            </SettingsRow>
            <SettingsRow label={t("address")} description={t("addressHint")}>
              <div className="w-full">
                <AddressFields
                  idPrefix="st-address"
                  value={form.address}
                  onChange={(address) => set({ address })}
                  errors={addressErrors}
                  disabled={!isManager}
                  inputClassName={pillInputSm}
                  selectClassName={pillSelectSm}
                />
              </div>
            </SettingsRow>
          </SettingsRows>
        </SettingsSection>
      </div>

      <SettingsSection title={t("policies")} hint={t("policiesHint")}>
        <SettingsRows>
          <SettingsRow label={t("slotGrid")} htmlFor="st-slot" description={t("slotGridHint")}>
            <WithUnit unit={t("unitMinutes")}>
            <select
              id="st-slot"
              className={cn(pillSelectSm, "w-full")}
              value={form.slotIntervalMin}
              disabled={!isManager}
              onChange={(e) => set({ slotIntervalMin: Number(e.target.value) })}
            >
              {[5, 10, 15, 20, 30, 45, 60].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            </WithUnit>
          </SettingsRow>
          <SettingsRow label={t("leadTime")} htmlFor="st-lead" description={t("leadTimeHint")}>
            <WithUnit unit={t("unitMinutes")}>
              <Input id="st-lead" className={numberInput} type="number" min={0} step={15} inputMode="numeric" value={form.leadTimeMin} disabled={!isManager} onChange={num("leadTimeMin")} />
            </WithUnit>
          </SettingsRow>
          <SettingsRow label={t("maxAdvance")} htmlFor="st-adv" description={t("maxAdvanceHint")}>
            <WithUnit unit={t("unitDays")}>
              <Input id="st-adv" className={numberInput} type="number" min={1} max={365} inputMode="numeric" value={form.maxAdvanceDays} disabled={!isManager} onChange={num("maxAdvanceDays")} />
            </WithUnit>
          </SettingsRow>
          <SettingsRow label={t("cancelWindow")} htmlFor="st-cancel" description={t("cancelWindowHint")}>
            <WithUnit unit={t("unitHours")}>
              <Input id="st-cancel" className={numberInput} type="number" min={0} max={336} inputMode="numeric" value={form.cancelWindowHours} disabled={!isManager} onChange={num("cancelWindowHours")} />
            </WithUnit>
          </SettingsRow>
        </SettingsRows>
      </SettingsSection>

      <SettingsSection title={t("reminders")} hint={t("remindersHint")}>
        <SettingsRows>
          {REMINDER_CHOICES.map((hours) => (
            <SettingsRow key={hours} compact label={reminderLabel(hours)} htmlFor={`st-rem-${hours}`}>
              <Switch
                id={`st-rem-${hours}`}
                disabled={!isManager}
                checked={form.reminderHoursBefore.includes(hours)}
                onChange={(e) =>
                  set({
                    reminderHoursBefore: e.target.checked
                      ? [...form.reminderHoursBefore, hours].sort((a, b) => b - a)
                      : form.reminderHoursBefore.filter((h) => h !== hours),
                  })
                }
              />
            </SettingsRow>
          ))}
        </SettingsRows>
        {form.reminderHoursBefore.length === 0 && <p className="text-sm text-muted-foreground">{t("noReminders")}</p>}
      </SettingsSection>

      {/* Pinned under the scrolling body, as in the design; only a manager can save. */}
      {isManager &&
        footer &&
        createPortal(
          <div className="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3 md:px-8 md:py-4">
            <div aria-live="polite" className="mr-auto flex min-w-0 items-center gap-1.5 text-sm text-body">
              {!dirty && save.isSuccess && <CircleCheck aria-hidden className="size-[18px]" />}
              {error || save.error ? (
                <FieldError message={error ?? (save.error instanceof ApiError ? save.error.message : undefined)} />
              ) : (
                status
              )}
            </div>
            <Button variant="ghost" className={ghostPillSm} onClick={close}>
              {common("cancel")}
            </Button>
            <Button className={pillButtonSm} onClick={submit} disabled={!dirty || save.isPending}>
              {save.isPending ? t("saving") : t("save")}
            </Button>
          </div>,
          footer,
        )}
    </div>
  );
}
