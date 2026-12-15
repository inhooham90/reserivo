"use client";

import {
  DISCOUNT_REASONS,
  MAX_TIP_SHARES,
  PAYMENT_METHODS,
  PRICE_NOTE_MAX,
  REFUND_REASON_MAX,
  TIP_METHODS,
  type DiscountReason,
  type PaymentMethod,
  type StaffAppointment,
  type TipMethod,
} from "@reserivo/shared";
import { useMutation } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { FieldError } from "@/components/field-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError } from "@/lib/api";
import { useSalon } from "@/lib/salon-context";
import { useFormat } from "@/lib/use-format";
import { cn } from "cn";

/** Shortcuts on the tip field. Manual entry always wins. */
const TIP_PERCENTS = [15, 18, 20, 25];

/**
 * Reads a dollar field (tip, price, discount). Empty is null (nobody recorded
 * one), which is not the same as a recorded zero, so the two must stay
 * distinguishable all the way down to the column. Undefined means the text is
 * not a usable amount.
 */
function parseDollars(input: string): number | null | undefined {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > 10_000) return undefined;
  return Math.round(value * 100);
}

const centsToInput = (cents: number | null) => (cents === null ? "" : (cents / 100).toFixed(2));

/** What was charged: the recorded final price, else the listed one. */
export const chargedCents = (a: StaffAppointment) => a.finalPriceCents ?? a.priceCents;

/**
 * A price being edited: the price of the work, less any discount, is the final
 * price. The two are kept apart because they mean different things: an added
 * toner raises the price and needs a note, a cash discount lowers it and needs
 * none. The API stores the final price and the discount.
 */
function usePriceDraft(appt: StaffAppointment) {
  const [price, setPrice] = useState(() => centsToInput(chargedCents(appt) + (appt.discountCents ?? 0)));
  const [note, setNote] = useState(appt.priceNote ?? "");
  const [discount, setDiscount] = useState(() => centsToInput(appt.discountCents));
  const [discountOpen, setDiscountOpen] = useState(appt.discountCents !== null);
  const [reason, setReason] = useState<DiscountReason | null>(appt.discountReason);

  const parsed = parseDollars(price);
  /** Before the discount. An emptied field is the listed price. */
  const before = parsed ?? appt.priceCents;
  const off = discountOpen ? parseDollars(discount) : null;
  const differs = parsed !== undefined && before !== appt.priceCents;
  const noteText = differs ? note.trim() || null : null;
  const tooMuch = typeof off === "number" && off > before;
  const charged = Math.max(0, before - (off ?? 0));
  const patch = {
    finalPriceCents: charged === appt.priceCents ? null : charged,
    priceNote: noteText,
    discountCents: off || null,
    discountReason: off ? reason : null,
  };
  return {
    price, setPrice, note, setNote, discount, setDiscount, discountOpen, setDiscountOpen, reason, setReason,
    priceInvalid: parsed === undefined,
    discountInvalid: off === undefined,
    tooMuch,
    differs,
    needsNote: differs && noteText === null,
    charged,
    off: off ?? 0,
    patch,
    valid: parsed !== undefined && off !== undefined && !tooMuch && !(differs && noteText === null),
    unchanged:
      patch.finalPriceCents === appt.finalPriceCents &&
      patch.priceNote === appt.priceNote &&
      patch.discountCents === appt.discountCents &&
      patch.discountReason === appt.discountReason,
  };
}

/** The price field, its note when the price changed, and a discount once one is asked for. */
function PriceFields({ id, appt, draft, label, during }: { id: string; appt: StaffAppointment; draft: ReturnType<typeof usePriceDraft>; label: string; during: boolean }) {
  const t = useTranslations("schedule.panel");
  const f = useFormat();
  const d = draft;
  return (
    <div data-component="PriceFields" className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input id={id} className="h-10 w-24 bg-card" inputMode="decimal" placeholder={centsToInput(appt.priceCents)} value={d.price} onChange={(e) => d.setPrice(e.target.value)} />
        {d.differs && (
          <Input
            aria-label={t("price.noteLabel")}
            className="h-10 min-w-0 flex-1 basis-40 bg-card"
            maxLength={PRICE_NOTE_MAX}
            placeholder={t("price.notePlaceholder")}
            value={d.note}
            onChange={(e) => d.setNote(e.target.value)}
          />
        )}
        {!d.discountOpen && (
          <Button type="button" size="xs" variant="outline" onClick={() => d.setDiscountOpen(true)}>
            {t("discount.add")}
          </Button>
        )}
      </div>
      <p className={cn("text-xs", d.priceInvalid ? "text-destructive" : "text-muted-foreground")}>
        {d.priceInvalid
          ? t("enterAmount")
          : d.needsNote
            ? t("price.noteRequired")
            : during
              ? t("price.duringHint", { price: f.servicePrice(appt.priceCents, appt.priceFrom) })
              : t(appt.priceFrom ? "finalPriceListedFrom" : "finalPriceListed", { price: f.cents(appt.priceCents) })}
      </p>
      {d.discountOpen && (
        <div data-component="DiscountFields" className="grid gap-1.5">
          <Label htmlFor={`${id}-discount`}>{t("discount.label")}</Label>
          <div className="flex flex-wrap items-center gap-1.5">
            <Input id={`${id}-discount`} className="h-10 w-24 bg-card" inputMode="decimal" placeholder="0.00" value={d.discount} onChange={(e) => d.setDiscount(e.target.value)} />
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={t("discount.remove")}
              onClick={() => {
                d.setDiscountOpen(false);
                d.setDiscount("");
                d.setReason(null);
              }}
            >
              <X aria-hidden />
            </Button>
            <div role="group" aria-label={t("discount.reason")} className="flex flex-wrap gap-1.5">
              {DISCOUNT_REASONS.map((r) => (
                <Button key={r} type="button" size="xs" variant={d.reason === r ? "default" : "outline"} aria-pressed={d.reason === r} onClick={() => d.setReason(d.reason === r ? null : r)}>
                  {t(`discount.${r}`)}
                </Button>
              ))}
            </div>
          </div>
          <p role="status" className={cn("text-xs", d.discountInvalid || d.tooMuch ? "text-destructive" : "font-medium")}>
            {d.discountInvalid ? t("enterAmount") : d.tooMuch ? t("discount.tooMuch") : t("discount.final", { price: f.cents(d.charged) })}
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * The price of one appointment, any discount and why it changed. Used while
 * the service is under way (from its start time), so whoever does the work can
 * write down an upsell for whoever takes the money, and afterwards to correct
 * the record.
 */
export function PriceEditor({
  appt,
  saving,
  during,
  onSave,
}: {
  appt: StaffAppointment;
  saving: boolean;
  /** The service is under way rather than completed: says so in the hint. */
  during: boolean;
  onSave: (patch: Record<string, unknown>) => void;
}) {
  const t = useTranslations("schedule.panel");
  const draft = usePriceDraft(appt);
  return (
    <div data-component="PriceEditor" className="grid gap-2">
      <PriceFields id="appt-price" appt={appt} draft={draft} label={t("price.label")} during={during} />
      <Button size="sm" className="h-10 justify-self-start px-4" disabled={saving || !draft.valid || draft.unchanged} onClick={() => onSave(draft.patch)}>
        {t("save")}
      </Button>
    </div>
  );
}

/** The complete step: the price, how they paid, done. Mounted when the step opens, so it starts from what is stored. */
export function CompleteForm({
  appt,
  saving,
  onComplete,
  onBack,
}: {
  appt: StaffAppointment;
  saving: boolean;
  onComplete: (patch: Record<string, unknown>) => void;
  onBack: () => void;
}) {
  const t = useTranslations("schedule.panel");
  const f = useFormat();
  const draft = usePriceDraft(appt);
  /** null means nobody recorded how they paid. */
  const [payment, setPayment] = useState<PaymentMethod | null>(null);
  return (
    <>
      <p className="text-xs">{t("confirmComplete", { client: appt.customer.name, service: appt.serviceName })}</p>
      {appt.deposit?.status === "PAID" && (
        <p className="text-xs font-medium">
          {t("deposit.toCollect", { deposit: f.cents(appt.deposit.cents), rest: f.cents(Math.max(0, draft.charged - appt.deposit.cents)) })}
        </p>
      )}
      <PriceFields id="appt-final" appt={appt} draft={draft} label={t("price.label")} during={false} />
      <div className="grid gap-1.5">
        <p className="text-xs text-muted-foreground">{t("howPaid")}</p>
        <div className="flex flex-wrap gap-1.5">
          {PAYMENT_METHODS.map((method) => (
            <Button key={method} size="xs" variant={payment === method ? "default" : "outline"} aria-pressed={payment === method} onClick={() => setPayment(payment === method ? null : method)}>
              {f.payment(method)}
            </Button>
          ))}
        </div>
      </div>
      {/* No tip here: whoever does the work is usually not who takes the money,
          and asking them about their own tip is awkward. It is recorded once
          the appointment is complete (TipEditor). */}
      <div className="flex gap-2">
        <Button size="sm" className="h-10 px-4" disabled={saving || !draft.valid} onClick={() => onComplete({ status: "COMPLETED", paymentMethod: payment, ...draft.patch })}>
          {t("yesComplete")}
        </Button>
        <Button size="sm" variant="ghost" className="h-10 px-4" onClick={onBack}>
          {t("notYet")}
        </Button>
      </div>
    </>
  );
}

/**
 * Records or corrects the tip on a completed appointment. How it was paid and
 * who it was shared with are optional and appear only once there is a tip.
 */
export function TipEditor({ appt, designer, saving, onSave }: { appt: StaffAppointment; designer: string; saving: boolean; onSave: (patch: Record<string, unknown>) => void }) {
  const t = useTranslations("schedule.panel");
  const f = useFormat();
  const [value, setValue] = useState(() => centsToInput(appt.tipCents));
  const [method, setMethod] = useState<TipMethod | null>(appt.tipMethod);
  const [shares, setShares] = useState(() => (appt.tipShares ?? []).map((s, key) => ({ key, name: s.name, amount: centsToInput(s.cents) })));
  const parsed = parseDollars(value);
  const priceCents = chargedCents(appt);
  const hasTip = typeof parsed === "number" && parsed > 0;
  const pct = appt.tipCents !== null && priceCents > 0 ? Math.round((appt.tipCents / priceCents) * 1000) / 10 : null;

  const rows = shares.map((s) => ({ name: s.name.trim(), cents: parseDollars(s.amount) ?? 0 }));
  const incomplete = hasTip && rows.some((r) => !r.name || r.cents <= 0);
  const shared = rows.reduce((sum, r) => sum + r.cents, 0);
  const over = hasTip && shared > parsed;
  const patch = {
    tipCents: parsed ?? null,
    tipMethod: hasTip ? method : null,
    tipShares: hasTip && rows.length ? rows : null,
  };
  const unchanged =
    patch.tipCents === appt.tipCents && patch.tipMethod === appt.tipMethod && JSON.stringify(patch.tipShares) === JSON.stringify(appt.tipShares?.map((s) => ({ name: s.name, cents: s.cents })) ?? null);
  const edit = (key: number, next: Partial<{ name: string; amount: string }>) => setShares((all) => all.map((s) => (s.key === key ? { ...s, ...next } : s)));
  const addShare = () => setShares((all) => [...all, { key: Math.max(-1, ...all.map((s) => s.key)) + 1, name: "", amount: "" }]);

  return (
    <div data-component="TipEditor" className="grid gap-1.5">
      <Label htmlFor="appt-tip-saved">{t("tip")}</Label>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input id="appt-tip-saved" className="h-8 w-24" inputMode="decimal" placeholder="$0.00" value={value} onChange={(e) => setValue(e.target.value)} />
        {TIP_PERCENTS.map((percent) => (
          <Button key={percent} size="xs" variant="outline" onClick={() => setValue(centsToInput(Math.round((priceCents * percent) / 100)))}>
            {percent}%
          </Button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{parsed === undefined ? t("tipInvalid") : pct !== null ? t("tipPct", { pct }) : t("tipNotRecorded")}</p>

      {hasTip && (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <div role="group" aria-label={t("split.paidBy")} className="flex gap-1.5">
              {TIP_METHODS.map((m) => (
                <Button key={m} size="xs" variant={method === m ? "default" : "outline"} aria-pressed={method === m} onClick={() => setMethod(method === m ? null : m)}>
                  {f.payment(m)}
                </Button>
              ))}
            </div>
            {shares.length < MAX_TIP_SHARES && (
              <Button size="xs" variant="outline" onClick={addShare}>
                {shares.length ? t("split.another") : t("split.add")}
              </Button>
            )}
          </div>
          {shares.map((s) => {
            const who = s.name.trim() || t("split.someone");
            return (
              <div key={s.key} data-component="TipShareRow" className="flex items-center gap-1.5">
                <Input aria-label={t("split.name")} placeholder={t("split.name")} className="h-8 min-w-0 flex-1" maxLength={60} value={s.name} onChange={(e) => edit(s.key, { name: e.target.value })} />
                <Input aria-label={t("split.amount", { name: who })} placeholder="$0.00" className="h-8 w-24" inputMode="decimal" value={s.amount} onChange={(e) => edit(s.key, { amount: e.target.value })} />
                <Button size="icon-xs" variant="ghost" aria-label={t("split.remove", { name: who })} onClick={() => setShares((all) => all.filter((x) => x.key !== s.key))}>
                  <X aria-hidden />
                </Button>
              </div>
            );
          })}
          {shares.length > 0 && (
            <p role="status" className={cn("text-xs", over ? "text-destructive" : "text-muted-foreground")}>
              {over ? t("split.over") : incomplete ? t("split.incomplete") : t("split.rest", { amount: f.cents(parsed - shared), designer })}
            </p>
          )}
        </>
      )}
      <Button size="xs" className="justify-self-start" disabled={saving || parsed === undefined || incomplete || over || unchanged} onClick={() => onSave(patch)}>
        {t("save")}
      </Button>
    </div>
  );
}

/**
 * A refund the business gave for a finished visit, written down by a manager.
 * It moves no money, and says so, because the deposit's own Refund button in
 * the same panel does.
 */
export function RefundSection({ appt, onChanged }: { appt: StaffAppointment; onChanged: (a: StaffAppointment) => void }) {
  const t = useTranslations("schedule.panel");
  const f = useFormat();
  const { salon, isManager } = useSalon();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const max = chargedCents(appt);
  const refund = appt.refund;
  const [amount, setAmount] = useState(() => centsToInput(refund?.amountCents ?? max));
  const [reason, setReason] = useState(refund?.reason ?? "");
  const url = `/salons/${salon.id}/appointments/${appt.id}/recorded-refund`;
  const done = (a: StaffAppointment) => {
    setEditing(false);
    setRemoving(false);
    onChanged(a);
  };
  const save = useMutation({ mutationFn: (json: object) => api<StaffAppointment>(url, { method: "POST", json }), onSuccess: done });
  const remove = useMutation({ mutationFn: () => api<StaffAppointment>(url, { method: "DELETE" }), onSuccess: done });
  const cents = parseDollars(amount);
  const ok = typeof cents === "number" && cents > 0 && cents <= max;
  const error = save.error ?? remove.error;

  if (!refund && (!isManager || appt.status !== "COMPLETED" || max === 0)) return null;
  const date = refund ? f.inTz(refund.at, salon.timezone, "dateWithYear") : "";

  return (
    <div data-component="RefundSection" className={cn("grid gap-2", (refund || editing) && "rounded-lg bg-destructive/10 p-3")}>
      {refund && (
        <div className="grid gap-0.5">
          <p className="font-medium">{refund.amountCents !== null ? t("refund.recorded", { amount: f.cents(refund.amountCents), date }) : t("refund.recordedHidden", { date })}</p>
          {refund.reason && <p>{refund.reason}</p>}
          {refund.by && <p className="text-xs text-body">{t("refund.by", { name: refund.by })}</p>}
        </div>
      )}
      {editing ? (
        <form
          method="post"
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (ok && reason.trim()) save.mutate({ amountCents: cents, reason: reason.trim() });
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="refund-amount">{t("refund.amount")}</Label>
            <Input id="refund-amount" className="h-10 w-28 bg-card" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            {!ok && <p className="text-xs text-destructive">{t("refund.tooMuch", { max: f.cents(max) })}</p>}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="refund-reason">{t("refund.reason")}</Label>
            <Input id="refund-reason" className="h-10 bg-card" maxLength={REFUND_REASON_MAX} placeholder={t("refund.reasonPlaceholder")} value={reason} onChange={(e) => setReason(e.target.value)} required />
          </div>
          <p className="text-xs text-body">{t("refund.hint")}</p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" className="h-10 px-4" disabled={!ok || !reason.trim() || save.isPending}>
              {t("refund.save")}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-10 px-4" onClick={() => setEditing(false)}>
              {t("back")}
            </Button>
          </div>
        </form>
      ) : removing ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs">{t("refund.removeConfirm")}</span>
          <Button size="xs" variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
            {t("refund.yesRemove")}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setRemoving(false)}>
            {t("back")}
          </Button>
        </div>
      ) : (
        isManager && (
          <div className="flex gap-2">
            <Button size="xs" variant="outline" onClick={() => setEditing(true)}>
              {refund ? t("refund.change") : t("refund.record")}
            </Button>
            {refund && (
              <Button size="xs" variant="ghost" onClick={() => setRemoving(true)}>
                {t("refund.remove")}
              </Button>
            )}
          </div>
        )
      )}
      <FieldError message={error instanceof ApiError ? error.message : undefined} />
    </div>
  );
}
