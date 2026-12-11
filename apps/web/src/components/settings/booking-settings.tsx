"use client";

import {
  DEFAULT_MAX_UPCOMING_PER_CLIENT,
  PERSONAL_INVITE_DAYS,
  type BookingInvite,
  type BookingMode,
  type CreateBookingInviteInput,
  type Salon,
} from "@reserivo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { FieldError } from "@/components/field-error";
import { SettingsRow, SettingsRows, SettingsSection } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { api, ApiError } from "@/lib/api";
import { salonKeys, useSalon } from "@/lib/salon-context";
import { useFormat } from "@/lib/use-format";
import { outlinePillSm, pillButtonSm, pillInputSm, pillSelectSm } from "@/lib/v3";
import { cn } from "cn";

const invitesKey = (salonId: string) => [...salonKeys.salon(salonId), "booking-invites"] as const;
const CAP_CHOICES = [1, 2, 3, 5, 10] as const;
const EXPIRY_CHOICES = [7, 30, 90] as const;
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Who may book online, how many bookings one client may hold, and the
 * invitations that let people book when the page is invitation only.
 *
 * The two policies are the business's (managers edit, like the Business
 * section); invitations are everyday work, so anyone on the team may send one.
 */
export default function BookingSettings() {
  const { salon, isManager } = useSalon();
  const t = useTranslations("settings.booking");

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <PolicyForm salon={salon} canEdit={isManager} />
      <ShareLinks salonId={salon.id} />
      <PersonalInvites salonId={salon.id} />
      {!isManager && <p className="text-sm text-muted-foreground">{t("managersOnly")}</p>}
    </div>
  );
}

function PolicyForm({ salon, canEdit }: { salon: Salon; canEdit: boolean }) {
  const t = useTranslations("settings.booking");
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<BookingMode>(salon.bookingMode);
  const [cap, setCap] = useState<number | null>(salon.maxUpcomingPerClient);
  const [reviews, setReviews] = useState(salon.reviewRequests);
  const dirty = mode !== salon.bookingMode || cap !== salon.maxUpcomingPerClient || reviews !== salon.reviewRequests;

  const save = useMutation({
    mutationFn: () => api<Salon>(`/salons/${salon.id}`, { method: "PATCH", json: { bookingMode: mode, maxUpcomingPerClient: cap, reviewRequests: reviews } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: salonKeys.salon(salon.id) }),
  });
  const set = (fn: () => void) => {
    save.reset();
    fn();
  };

  // A cap the business set by hand (e.g. 4 through the API) still shows as itself.
  const caps = CAP_CHOICES.includes(cap as (typeof CAP_CHOICES)[number]) || cap === null ? CAP_CHOICES : [...CAP_CHOICES, cap].sort((a, b) => a - b);

  return (
    <>
      <SettingsSection title={t("whoTitle")} hint={t("whoHint")}>
        <SettingsRows>
          {(["PUBLIC", "INVITE_ONLY"] as const).map((value) => (
            <label key={value} className="flex cursor-pointer items-start gap-3 px-4 py-4 md:px-6">
              <input
                type="radio"
                name="booking-mode"
                className="mt-1 size-4 accent-primary"
                checked={mode === value}
                disabled={!canEdit}
                onChange={() => set(() => setMode(value))}
              />
              <span className="grid gap-0.5">
                <span className="text-sm font-medium">{t(`mode.${value}.label`)}</span>
                <span className="text-sm text-muted-foreground">{t(`mode.${value}.hint`, { slug: salon.slug })}</span>
              </span>
            </label>
          ))}
        </SettingsRows>
      </SettingsSection>

      <SettingsSection title={t("capTitle")} hint={t("capHint")}>
        <SettingsRows>
          <SettingsRow label={t("capLabel")} htmlFor="bk-cap" compact>
            <select
              id="bk-cap"
              className={pillSelectSm}
              value={cap ?? ""}
              disabled={!canEdit}
              onChange={(e) => set(() => setCap(e.target.value ? Number(e.target.value) : null))}
            >
              {caps.map((n) => (
                <option key={n} value={n}>
                  {t("capValue", { count: n })}
                  {n === DEFAULT_MAX_UPCOMING_PER_CLIENT ? ` (${t("recommended")})` : ""}
                </option>
              ))}
              <option value="">{t("capNone")}</option>
            </select>
          </SettingsRow>
        </SettingsRows>
      </SettingsSection>

      <SettingsSection title={t("reviewsTitle")} hint={t("reviewsHint")}>
        <SettingsRows>
          <label data-component="ReviewRequestsSwitch" className="flex cursor-pointer items-start gap-3 px-4 py-4 md:px-6">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-primary"
              checked={reviews}
              disabled={!canEdit}
              onChange={(e) => set(() => setReviews(e.target.checked))}
            />
            <span className="grid gap-0.5">
              <span className="text-sm font-medium">{t("reviewsLabel")}</span>
              <span className="text-sm text-muted-foreground">{t("reviewsDetail")}</span>
            </span>
          </label>
        </SettingsRows>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-3">
            <Button className={pillButtonSm} disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? t("saving") : t("save")}
            </Button>
            <span aria-live="polite" className="text-sm text-body">
              {save.isSuccess && !dirty ? t("saved") : null}
            </span>
            <FieldError message={save.error?.message} />
          </div>
        )}
      </SettingsSection>
    </>
  );
}

function useInvites(salonId: string) {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: invitesKey(salonId), queryFn: () => api<BookingInvite[]>(`/salons/${salonId}/booking-invites`) });
  const refresh = () => queryClient.invalidateQueries({ queryKey: invitesKey(salonId) });
  const create = useMutation({
    mutationFn: (input: CreateBookingInviteInput) => api<BookingInvite>(`/salons/${salonId}/booking-invites`, { method: "POST", json: input }),
    onSuccess: refresh,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api<BookingInvite>(`/salons/${salonId}/booking-invites/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
  });
  return { list, create, revoke };
}

function ShareLinks({ salonId }: { salonId: string }) {
  const t = useTranslations("settings.booking");
  const { list, create, revoke } = useInvites(salonId);
  const [label, setLabel] = useState("");
  const [expiry, setExpiry] = useState<number | null>(null);
  const links = list.data?.filter((i) => i.kind === "LINK") ?? [];

  return (
    <SettingsSection title={t("linksTitle")} hint={t("linksHint")}>
      <form
        method="post"
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate({ kind: "LINK", label: label.trim() || undefined, expiresInDays: expiry }, { onSuccess: () => setLabel("") });
        }}
      >
        <div className="grid min-w-0 flex-1 basis-56 gap-1.5">
          <label htmlFor="link-label" className="text-sm font-medium">
            {t("linkLabel")}
          </label>
          <Input id="link-label" className={pillInputSm} maxLength={60} placeholder={t("linkLabelPlaceholder")} value={label} onChange={(e) => setLabel(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="link-expiry" className="text-sm font-medium">
            {t("expiryLabel")}
          </label>
          <select id="link-expiry" className={pillSelectSm} value={expiry ?? ""} onChange={(e) => setExpiry(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{t("expiryNever")}</option>
            {EXPIRY_CHOICES.map((d) => (
              <option key={d} value={d}>
                {t("expiryDays", { days: d })}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" className={pillButtonSm} disabled={create.isPending}>
          {t("newLink")}
        </Button>
      </form>
      <FieldError message={create.error instanceof ApiError ? create.error.message : undefined} />
      <InviteList invites={links} empty={t("noLinks")} loading={list.isPending} onRevoke={(id) => revoke.mutate(id)} revoking={revoke.isPending} />
    </SettingsSection>
  );
}

function PersonalInvites({ salonId }: { salonId: string }) {
  const t = useTranslations("settings.booking");
  const { list, create, revoke } = useInvites(salonId);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const sent = list.data?.filter((i) => i.kind === "PERSONAL") ?? [];
  const err = create.error instanceof ApiError ? create.error : null;

  return (
    <SettingsSection title={t("personalTitle")} hint={t("personalHint", { days: PERSONAL_INVITE_DAYS })}>
      <form
        method="post"
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setSentTo(null);
          const to = email.trim();
          create.mutate(
            { kind: "PERSONAL", email: to, name: name.trim() || undefined },
            {
              onSuccess: () => {
                setSentTo(to);
                setEmail("");
                setName("");
              },
            },
          );
        }}
      >
        <div className="grid min-w-0 flex-1 basis-56 gap-1.5">
          <label htmlFor="invite-email" className="text-sm font-medium">
            {t("email")}
          </label>
          <Input id="invite-email" type="email" required autoComplete="off" className={pillInputSm} value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="grid min-w-0 flex-1 basis-40 gap-1.5">
          <label htmlFor="invite-name" className="text-sm font-medium">
            {t("name")}
          </label>
          <Input id="invite-name" autoComplete="off" maxLength={100} className={pillInputSm} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button type="submit" className={pillButtonSm} disabled={create.isPending}>
          {create.isPending ? t("sending") : t("send")}
        </Button>
      </form>
      {sentTo && (
        <p role="status" className="text-sm text-body">
          {t("sent", { email: sentTo })}
        </p>
      )}
      <FieldError message={err?.issues[0]?.message ?? err?.message} />
      <h4 className="mt-2 text-sm font-semibold">{t("invitedTitle")}</h4>
      <InviteList invites={sent} empty={t("noInvites")} loading={list.isPending} onRevoke={(id) => revoke.mutate(id)} revoking={revoke.isPending} />
    </SettingsSection>
  );
}

function InviteList({
  invites,
  empty,
  loading,
  onRevoke,
  revoking,
}: {
  invites: BookingInvite[];
  empty: string;
  loading: boolean;
  onRevoke: (id: string) => void;
  revoking: boolean;
}) {
  const t = useTranslations("settings.booking");
  const f = useFormat();
  const [copied, setCopied] = useState<string | null>(null);
  if (loading) return null;
  if (invites.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;

  const copy = async (inv: BookingInvite) => {
    try {
      await navigator.clipboard.writeText(inv.url);
      setCopied(inv.id);
    } catch {
      // The link is also shown as text; it can be selected by hand.
    }
  };

  return (
    <SettingsRows>
      {invites.map((inv) => (
        <div key={inv.id} data-component="BookingInviteRow" className="grid gap-2 px-4 py-3 md:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{inv.kind === "LINK" ? (inv.label ?? t("untitledLink")) : inv.name ? `${inv.name} · ${inv.email}` : inv.email}</span>
            <Badge variant={inv.state === "active" ? "secondary" : "outline"}>{t(`state.${inv.state}`)}</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {[
              t("uses", { count: inv.useCount }),
              inv.expiresAt && inv.state === "active" ? t("expires", { date: f.inTz(inv.expiresAt, browserZone(), "dateWithYear") }) : null,
              inv.createdByName ? t("createdBy", { name: inv.createdByName }) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {inv.state === "active" && (
            <div className="flex flex-wrap items-center gap-2">
              {inv.kind === "LINK" && (
                <>
                  <code className={cn("min-w-0 flex-1 basis-64 truncate rounded-full bg-muted px-4 py-2 text-xs")}>{inv.url}</code>
                  <Button type="button" variant="outline" className={outlinePillSm} onClick={() => void copy(inv)}>
                    {copied === inv.id ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
                    {copied === inv.id ? t("copied") : t("copy")}
                  </Button>
                </>
              )}
              <Button
                type="button"
                variant="outline"
                className={outlinePillSm}
                disabled={revoking}
                onClick={() => {
                  if (confirm(t("revokeConfirm"))) onRevoke(inv.id);
                }}
              >
                {t("revoke")}
              </Button>
            </div>
          )}
        </div>
      ))}
    </SettingsRows>
  );
}
