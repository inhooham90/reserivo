"use client";

import { US_STATES } from "@reserivo/shared";
import { useTranslations } from "next-intl";
import { FieldError } from "@/components/field-error";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "cn";

/** The four parts as the form edits them: plain strings, "" for empty. */
export interface AddressDraft {
  line: string;
  city: string;
  state: string;
  zip: string;
}

export const emptyAddress: AddressDraft = { line: "", city: "", state: "", zip: "" };

export const isBlankAddress = (a: AddressDraft) => !a.line.trim() && !a.city.trim() && !a.state && !a.zip.trim();

/**
 * A US business address: street, city, state (a list of the 50 states and DC)
 * and ZIP. Controlled, so it serves both the react-hook-form request card and
 * the settings pane's plain state. Validation is the shared
 * `businessAddressSchema`; this only shows the messages it produces.
 */
export function AddressFields({
  idPrefix,
  value,
  onChange,
  errors,
  disabled,
  inputClassName,
  selectClassName,
}: {
  idPrefix: string;
  value: AddressDraft;
  onChange: (next: AddressDraft) => void;
  errors?: Partial<Record<keyof AddressDraft, string>>;
  disabled?: boolean;
  inputClassName?: string;
  selectClassName?: string;
}) {
  const t = useTranslations("address");
  const set = (patch: Partial<AddressDraft>) => onChange({ ...value, ...patch });
  const id = (part: keyof AddressDraft) => `${idPrefix}-${part}`;
  const invalid = (part: keyof AddressDraft) => (errors?.[part] ? { "aria-invalid": true, "aria-describedby": `${id(part)}-error` } : {});

  return (
    <div data-component="AddressFields" className="grid gap-3">
      <div className="grid gap-1.5">
        <Label htmlFor={id("line")}>{t("line")}</Label>
        <Input
          id={id("line")}
          autoComplete="address-line1"
          className={inputClassName}
          value={value.line}
          disabled={disabled}
          onChange={(e) => set({ line: e.target.value })}
          {...invalid("line")}
        />
        <FieldError id={`${id("line")}-error`} message={errors?.line} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={id("city")}>{t("city")}</Label>
        <Input
          id={id("city")}
          autoComplete="address-level2"
          className={inputClassName}
          value={value.city}
          disabled={disabled}
          onChange={(e) => set({ city: e.target.value })}
          {...invalid("city")}
        />
        <FieldError id={`${id("city")}-error`} message={errors?.city} />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,9rem)] gap-3">
        <div className="grid content-start gap-1.5">
          <Label htmlFor={id("state")}>{t("state")}</Label>
          <select
            id={id("state")}
            autoComplete="address-level1"
            className={cn("h-9 w-full rounded-md border border-input bg-card px-3 text-sm", selectClassName)}
            value={value.state}
            disabled={disabled}
            onChange={(e) => set({ state: e.target.value })}
            {...invalid("state")}
          >
            <option value="">{t("statePlaceholder")}</option>
            {US_STATES.map((s) => (
              <option key={s.code} value={s.code}>
                {s.name}
              </option>
            ))}
          </select>
          <FieldError id={`${id("state")}-error`} message={errors?.state} />
        </div>
        <div className="grid content-start gap-1.5">
          <Label htmlFor={id("zip")}>{t("zip")}</Label>
          <Input
            id={id("zip")}
            autoComplete="postal-code"
            inputMode="numeric"
            maxLength={10}
            className={inputClassName}
            value={value.zip}
            disabled={disabled}
            onChange={(e) => set({ zip: e.target.value })}
            {...invalid("zip")}
          />
          <FieldError id={`${id("zip")}-error`} message={errors?.zip} />
        </div>
      </div>
    </div>
  );
}
