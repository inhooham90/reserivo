"use client";

import {
  addDays,
  SMS_PROGRAM_ENABLED,
  todayIn,
  type AvailabilityResponse,
  type BookAnyAppointmentInput,
  type BookAppointmentInput,
  type CustomerAppointment,
  type PublicBookingInvite,
  type PublicSalon,
} from "@reserivo/shared";
import { Turnstile, TURNSTILE_SITE_KEY } from "@/components/booking/turnstile";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronRight, Mail, UsersRound } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { Link } from "@/i18n/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Locale } from "@/i18n/routing";
import { errorId, FieldError, invalidProps } from "@/components/field-error";
import { useFocusOnChange } from "@/lib/use-focus-on-change";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { RatingSummary } from "@/components/rating/stars";
import { SmsConsent } from "@/components/booking/sms-consent";
import { BusinessContact } from "@/components/business-contact";
import { AddToCalendar } from "@/components/calendar/add-to-calendar";
import { useFormat } from "@/lib/use-format";
import { outlinePillSm, pillButton, pillInput, textLink } from "@/lib/v3";
import { cn } from "cn";

type Designer = PublicSalon["designers"][number];
type Service = Designer["services"][number];
/** Who the booking is with: a named team member, or whoever is free. */
type Who = Designer | "anyone";
/**
 * One thing on the menu. Every team member owns their own copy of a service,
 * so "Anyone available" merges copies that share a name into one line, with
 * one option per person; a named team member's service has one option.
 */
interface Offer {
  key: string;
  name: string;
  category: string | null;
  description: string | null;
  options: { designer: Designer; service: Service }[];
}
type Step =
  | { kind: "member" }
  | { kind: "pick"; who?: Who }
  | { kind: "time"; who?: Who; offer: Offer }
  | { kind: "details"; who?: Who; offer: Offer; startAt: string }
  | { kind: "done"; appt: CustomerAppointment };
/** A checked invitation: the token goes on every request, the details pre-fill the form. Null without one. */
type Access = { token: string; invited: PublicBookingInvite } | null;
const inviteParam = (access: Access) => (access ? `&invite=${encodeURIComponent(access.token)}` : "");

const offerOf = (designer: Designer, service: Service): Offer => ({
  key: service.id,
  name: service.name,
  category: service.category,
  description: service.description,
  options: [{ designer, service }],
});

/** One line per business menu item, in the order they first appear on the page. */
function anyoneOffers(designers: Designer[]): Offer[] {
  const byItem = new Map<string, Offer>();
  for (const designer of designers) {
    for (const service of designer.services) {
      const key = service.menuItemId;
      const offer = byItem.get(key);
      if (offer) offer.options.push({ designer, service });
      else byItem.set(key, { ...offerOf(designer, service), key });
    }
  }
  return [...byItem.values()];
}

const range = (values: number[]) => ({ min: Math.min(...values), max: Math.max(...values) });

/** "$45.00", or "$45.00–$65.00" when the team members price it differently, with a "+" when it is a starting price. The same for length. */
function useOfferText() {
  const f = useFormat();
  const t = useTranslations("booking.anyone");
  return {
    price: (offer: Offer) => {
      const { min, max } = range(offer.options.map((o) => o.service.priceCents));
      const from = offer.options.some((o) => o.service.priceFrom);
      return min === max ? f.servicePrice(min, from) : t("range", { min: f.cents(min), max: f.servicePrice(max, from) });
    },
    duration: (offer: Offer) => {
      const { min, max } = range(offer.options.map((o) => o.service.durationMin));
      return min === max ? f.duration(min) : t("range", { min: f.duration(min), max: f.duration(max) });
    },
    /** What booking it costs up front, or null when nobody who offers it asks for a deposit. A missing one counts as $0 in a range. */
    deposit: (offer: Offer) => {
      const { min, max } = range(offer.options.map((o) => o.service.depositCents ?? 0));
      if (max === 0) return null;
      return min === max ? f.cents(min) : t("range", { min: f.cents(min), max: f.cents(max) });
    },
  };
}

const DAYS_SHOWN = 14;

/** Keys under booking.steps. The English "Your details" is quoted on /sms, so keep that wording. */
const STEPS = ["service", "time", "details"] as const;
/** With more than one bookable team member the flow opens on choosing one, so nobody scrolls past everyone else's menu. */
const STEPS_WITH_MEMBER = ["member", ...STEPS] as const;
type StepKey = (typeof STEPS_WITH_MEMBER)[number];

/**
 * The customer's path from menu to confirmed booking, on the Morrri v3 design
 * (DESIGN.md): pill controls, containers told apart by tone rather than
 * borders, navy only on the primary action and the selected day. Every color
 * is a token so a salon's accent can take over.
 *
 * On wide screens the flow sits beside a sticky summary of what has been chosen
 * so far; on phones the same summary is shown inline above each step instead.
 *
 * A business with more than one bookable team member gets a first step for
 * choosing one, and the menu then lists only that person's services. A solo
 * business goes straight to its menu. "Anyone available" heads that first
 * step: the menu merges everyone's services, the times are everyone's free
 * times, and the server picks who when the booking is made.
 */
export function BookingFlow({ salon, invite, memberId }: { salon: PublicSalon; invite?: string; memberId?: string }) {
  const t = useTranslations("booking.invite");
  const dep = useTranslations("booking.deposit");
  const withServices = salon.designers.filter((d) => d.services.length > 0);
  const pickMember = withServices.length > 1;
  const steps: readonly StepKey[] = pickMember ? STEPS_WITH_MEMBER : STEPS;
  // A team member's own link starts past the member step; Back still reaches the whole team.
  const preselected = pickMember ? withServices.find((d) => d.id === memberId) : undefined;
  const [step, setStep] = useState<Step>(
    preselected ? { kind: "pick", who: preselected } : pickMember ? { kind: "member" } : { kind: "pick" },
  );
  const [bookedAs, setBookedAs] = useState("");
  // Each step replaces the last, so focus follows to its heading.
  const stepRef = useFocusOnChange(step.kind);
  const returned = useDepositReturn(salon.slug);

  // An invitation is read once, up front: a personal one pre-fills the form,
  // and a dead one is said plainly instead of failing at the last step.
  const invitation = useQuery({
    queryKey: ["public-invite", salon.slug, invite],
    queryFn: () => api<PublicBookingInvite>(`/public/salons/${salon.slug}/invites/${encodeURIComponent(invite!)}`),
    enabled: Boolean(invite),
    retry: false,
    staleTime: Infinity,
  });
  if (invite && invitation.isPending) return <p className="text-muted-foreground">{t("checking")}</p>;
  // A dead link on an open page just books without it; on an invitation-only page it is the end of the road.
  if (invite && invitation.isError && salon.bookingMode === "INVITE_ONLY") {
    return (
      <p data-component="BookingInviteInvalid" className="max-w-[56ch] text-lg text-body">
        {t("invalid", { name: salon.name })}
      </p>
    );
  }
  const access: Access = invitation.data ? { token: invite!, invited: invitation.data } : null;

  if (returned.kind === "settling") return <p className="text-lg text-muted-foreground">{dep("checking")}</p>;
  if (returned.kind === "settled") {
    return returned.appt.status === "CANCELLED" ? <DepositRefunded appt={returned.appt} /> : <Confirmation appt={returned.appt} email="" />;
  }
  if (step.kind === "done") return <Confirmation appt={step.appt} email={bookedAs} />;

  const current = steps.indexOf(step.kind === "member" ? "member" : step.kind === "pick" ? "service" : step.kind);
  const chosen = step.kind === "member" ? null : step;

  let body: React.ReactNode;
  if (step.kind === "details") {
    body = (
      <Details
        salon={salon}
        who={step.who}
        offer={step.offer}
        startAt={step.startAt}
        access={access}
        onBack={() => setStep({ kind: "time", who: step.who, offer: step.offer })}
        onDone={(appt, email) => {
          setBookedAs(email);
          setStep({ kind: "done", appt });
        }}
      />
    );
  } else if (step.kind === "time") {
    body = (
      <TimePicker
        salon={salon}
        access={access}
        who={step.who}
        offer={step.offer}
        onBack={() => setStep({ kind: "pick", who: step.who })}
        onPick={(startAt) => setStep({ kind: "details", who: step.who, offer: step.offer, startAt })}
      />
    );
  } else if (step.kind === "member") {
    body = <MemberPicker designers={withServices} onPick={(who) => setStep({ kind: "pick", who })} />;
  } else {
    body = (
      <Menu
        who={step.who}
        designers={step.who && step.who !== "anyone" ? [step.who] : withServices}
        onBack={pickMember ? () => setStep({ kind: "member" }) : undefined}
        onPick={(offer) => setStep({ kind: "time", who: step.who, offer })}
      />
    );
  }

  return (
    <div className="grid gap-10 lg:grid-cols-12 lg:gap-12">
      <div ref={stepRef} className="grid content-start gap-8 lg:col-span-8">
        {returned.kind === "released" && (
          <p role="status" className="rounded-lg bg-butter p-4">
            {dep("cancelled")}
          </p>
        )}
        <Steps steps={steps} current={current} />
        {body}
      </div>
      <aside className="hidden lg:col-span-4 lg:block">
        <div className="sticky top-8">
          <BookingSummary
            salon={salon}
            who={chosen?.who}
            offer={chosen && "offer" in chosen ? chosen.offer : undefined}
            startAt={chosen && "startAt" in chosen ? chosen.startAt : undefined}
          />
        </div>
      </aside>
    </div>
  );
}

function Steps({ steps, current }: { steps: readonly StepKey[]; current: number }) {
  const t = useTranslations("booking.steps");
  return (
    <ol aria-label={t("label")} className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
      {steps.map((step, i) => (
        <li
          key={step}
          aria-current={i === current ? "step" : undefined}
          className={cn("flex items-center gap-2", i === current ? "font-medium text-foreground" : "text-muted-foreground")}
        >
          <span
            aria-hidden
            className={cn(
              "grid size-7 place-items-center rounded-full border border-input text-xs tabular-nums",
              // DESIGN.md: a checked state is Ink, never Navy; navy stays on the primary button.
              i < current && "border-foreground bg-foreground text-background",
              i === current && "border-foreground",
            )}
          >
            {i < current ? <Check className="size-3.5" /> : i + 1}
          </span>
          {t(step)}
        </li>
      ))}
    </ol>
  );
}

/** Initials stand in until a designer uploads a photo. Array.from keeps a surrogate pair whole. */
function Avatar({ designer }: { designer: Designer }) {
  if (designer.photoUrl) {
    // A salon's own upload, from wherever it is hosted; next/image would need every host allow-listed.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={designer.photoUrl} alt="" className="size-14 shrink-0 rounded-full object-cover" />;
  }
  const initials = designer.displayName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join("")
    .toUpperCase();
  return (
    <span
      aria-hidden
      className="grid size-14 shrink-0 place-items-center rounded-full bg-lavender font-display text-lg text-foreground"
    >
      {initials}
    </span>
  );
}

const memberCard =
  "group flex items-start gap-4 rounded-lg p-5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * The first step at a business with several team members: one card each,
 * their menu behind it, and "Anyone available" first for the client who just
 * wants a time. It spans the row and sits on lavender so it reads as the
 * other kind of answer, not as one more person.
 */
function MemberPicker({ designers, onPick }: { designers: Designer[]; onPick: (who: Who) => void }) {
  const f = useFormat();
  const t = useTranslations("booking.member");
  const anyone = useTranslations("booking.anyone");
  const offers = anyoneOffers(designers);
  return (
    <div className="grid gap-5 animate-in fade-in duration-300">
      <h2 className="text-2xl md:text-3xl">{t("title")}</h2>
      <ul className="grid gap-3 sm:grid-cols-2">
        <li className="grid sm:col-span-2">
          <button type="button" onClick={() => onPick("anyone")} className={cn(memberCard, "bg-lavender hover:bg-lavender/70")}>
            <span aria-hidden className="grid size-14 shrink-0 place-items-center rounded-full bg-card text-foreground">
              <UsersRound className="size-6" />
            </span>
            <span className="grid min-w-0 flex-1 gap-1 pt-1">
              <span className="text-lg font-medium">{anyone("title")}</span>
              <span className="text-sm text-body">{anyone("body")}</span>
              <span className="text-sm text-body tabular-nums">
                {t("services", {
                  count: offers.length,
                  price: f.cents(Math.min(...designers.flatMap((d) => d.services.map((s) => s.priceCents)))),
                })}
              </span>
            </span>
            <span
              aria-hidden
              className="grid size-8 shrink-0 place-items-center self-center rounded-full bg-card transition-transform group-hover:translate-x-0.5"
            >
              <ChevronRight className="size-4" />
            </span>
          </button>
        </li>
        {designers.map((d) => (
          <li key={d.id} className="grid">
            <button
              type="button"
              onClick={() => onPick(d)}
              className={cn(memberCard, "bg-muted hover:bg-surface-muted focus-visible:bg-surface-muted")}
            >
              <Avatar designer={d} />
              <span className="grid min-w-0 flex-1 gap-1 pt-1">
                <span className="text-lg font-medium">{d.displayName}</span>
                <RatingSummary rating={d.rating} />
                {d.bio && <span className="line-clamp-2 text-sm text-muted-foreground">{d.bio}</span>}
                <span className="text-sm text-muted-foreground tabular-nums">
                  {t("services", {
                    count: d.services.length,
                    price: f.cents(Math.min(...d.services.map((s) => s.priceCents))),
                  })}
                </span>
              </span>
              <span
                aria-hidden
                className="grid size-8 shrink-0 place-items-center self-center rounded-full bg-card transition-transform group-hover:translate-x-0.5"
              >
                <ChevronRight className="size-4" />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Menu({
  who,
  designers: withServices,
  onBack,
  onPick,
}: {
  who?: Who;
  designers: Designer[];
  onBack?: () => void;
  onPick: (offer: Offer) => void;
}) {
  const f = useFormat();
  const t = useTranslations("booking");
  const text = useOfferText();

  if (who === "anyone") {
    return (
      <div className="grid gap-8">
        {onBack && <BackButton onClick={onBack}>{t("back.allMembers")}</BackButton>}
        <section className="grid gap-5 animate-in fade-in slide-in-from-bottom-2 duration-500">
          <div className="flex items-start gap-4">
            <span aria-hidden className="grid size-14 shrink-0 place-items-center rounded-full bg-lavender text-foreground">
              <UsersRound className="size-6" />
            </span>
            <div className="grid gap-1 pt-1">
              <h2 className="text-2xl md:text-3xl">{t("anyone.title")}</h2>
              <p className="max-w-prose text-muted-foreground">{t("anyone.menuHint")}</p>
            </div>
          </div>
          <ul className="divide-y divide-border overflow-hidden rounded-lg bg-muted">
            {anyoneOffers(withServices).map((offer) => (
              <li key={offer.key}>
                <MenuItem
                  name={offer.name}
                  price={text.price(offer)}
                  meta={[
                    text.duration(offer),
                    offer.category,
                    t("anyone.teamCount", { count: offer.options.length }),
                    text.deposit(offer) && t("deposit.menu", { amount: text.deposit(offer)! }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  description={offer.description}
                  onClick={() => onPick(offer)}
                />
              </li>
            ))}
          </ul>
          {withServices.some((d) => d.services.some((s) => s.priceFrom)) && <p data-component="PriceFromNote" className="text-sm text-muted-foreground">{t("priceFromNote")}</p>}
        </section>
      </div>
    );
  }

  if (withServices.length === 0) {
    return (
      <div className="grid justify-items-center gap-4 rounded-lg bg-muted px-6 py-10 text-center">
        <Image src="/images/mona-binoculars.png" alt="" width={720} height={715} sizes="160px" className="h-auto w-40" />
        <p className="text-lg">{t("settingUp")}</p>
      </div>
    );
  }

  return (
    <div className="grid gap-8">
      {onBack && <BackButton onClick={onBack}>{t("back.allMembers")}</BackButton>}
      <div className="grid gap-14">
        {withServices.map((d) => (
          <section key={d.id} className="grid gap-5 animate-in fade-in slide-in-from-bottom-2 duration-500">
            <div className="flex items-start gap-4">
              <Avatar designer={d} />
              <div className="grid gap-1 pt-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h2 className="text-2xl md:text-3xl">{d.displayName}</h2>
                  <RatingSummary rating={d.rating} />
                </div>
                {d.bio && <p className="max-w-prose text-muted-foreground">{d.bio}</p>}
              </div>
            </div>
            <ul className="divide-y divide-border overflow-hidden rounded-lg bg-muted">
              {d.services.map((s) => (
                <li key={s.id}>
                  <MenuItem
                    name={s.name}
                    price={f.servicePrice(s.priceCents, s.priceFrom)}
                    meta={[f.duration(s.durationMin), s.category, s.depositCents && t("deposit.menu", { amount: f.cents(s.depositCents) })]
                      .filter(Boolean)
                      .join(" · ")}
                    description={s.description}
                    onClick={() => onPick(offerOf(d, s))}
                  />
                </li>
              ))}
            </ul>
            {d.services.some((s) => s.priceFrom) && <p data-component="PriceFromNote" className="text-sm text-muted-foreground">{t("priceFromNote")}</p>}
          </section>
        ))}
      </div>
    </div>
  );
}

function MenuItem({
  name,
  price,
  meta,
  description,
  onClick,
}: {
  name: string;
  price: string;
  meta: string;
  description: string | null;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group grid w-full grid-cols-[1fr_auto] items-baseline gap-x-6 gap-y-1 px-6 py-5 text-left transition-colors hover:bg-surface-muted focus-visible:bg-surface-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <span className="text-lg font-medium">{name}</span>
      <span className="flex items-center gap-3 text-lg tabular-nums">
        {price}
        <span
          aria-hidden
          className="grid size-8 place-items-center self-center rounded-full bg-card transition-transform group-hover:translate-x-0.5"
        >
          <ChevronRight className="size-4" />
        </span>
      </span>
      <span className="text-sm text-muted-foreground">{meta}</span>
      {description && <span className="col-span-2 max-w-prose text-sm text-muted-foreground">{description}</span>}
    </button>
  );
}

/** The sticky panel beside the flow on wide screens. */
/** The team member named on a choice: the one picked, or the only one offering it. Null for "anyone". */
function namedDesigner(who: Who | undefined, offer: Offer | undefined): Designer | null {
  if (who && who !== "anyone") return who;
  if (!who && offer?.options.length === 1) return offer.options[0].designer;
  return null;
}

function BookingSummary({
  salon,
  who,
  offer,
  startAt,
}: {
  salon: PublicSalon;
  who?: Who;
  offer?: Offer;
  startAt?: string;
}) {
  const f = useFormat();
  const t = useTranslations("booking.summary");
  const anyone = useTranslations("booking.anyone");
  const text = useOfferText();
  const designer = namedDesigner(who, offer);
  return (
    <div className="grid gap-5 rounded-lg bg-butter p-8">
      <p className="font-display text-[28px] leading-[1.3] font-medium tracking-[-0.01em]">{t("title")}</p>
      {who || offer ? (
        <dl className="grid gap-4">
          <div className="grid gap-0.5">
            <dt className="text-sm text-muted-foreground">{t("service")}</dt>
            {offer ? (
              <>
                <dd className="font-medium">{offer.name}</dd>
                <dd className="text-sm text-muted-foreground">{text.duration(offer)}</dd>
              </>
            ) : (
              <dd className="text-muted-foreground">{t("chooseService")}</dd>
            )}
          </div>
          <div className="grid gap-0.5">
            <dt className="text-sm text-muted-foreground">{t("with")}</dt>
            <dd className="font-medium">{designer ? designer.displayName : anyone("title")}</dd>
            {!designer && <dd className="text-sm text-muted-foreground">{anyone("assigned")}</dd>}
          </div>
          {offer && (
            <>
              <div className="grid gap-0.5">
                <dt className="text-sm text-muted-foreground">{t("when")}</dt>
                <dd className={cn(startAt ? "font-medium" : "text-muted-foreground")}>
                  {startAt ? f.inTz(startAt, salon.timezone, "dateTimeLong") : t("chooseTime")}
                </dd>
              </div>
              <div className="flex items-baseline justify-between border-t pt-4">
                <dt className="text-sm text-muted-foreground">{t("price")}</dt>
                <dd className="text-lg tabular-nums">{text.price(offer)}</dd>
              </div>
              {text.deposit(offer) && (
                <div className="flex items-baseline justify-between">
                  <dt className="text-sm text-muted-foreground">{t("depositNow")}</dt>
                  <dd className="text-lg tabular-nums">{text.deposit(offer)}</dd>
                </div>
              )}
            </>
          )}
        </dl>
      ) : (
        <p className="text-muted-foreground">{t("nothing")}</p>
      )}
      <ul className="grid gap-2 border-t pt-4 text-sm text-muted-foreground">
        {/* Node and the browser ship different ICU data, so the zone's name can
            differ by a word ("북미 동부" vs "미 동부"). Only this text may differ. */}
        <li suppressHydrationWarning>{t("timezone", { tz: f.timezone(salon.timezone) })}</li>
        <li>{t("cancellation", { hours: salon.cancelWindowHours })}</li>
        <li>{offer && text.deposit(offer) ? t("payRestAtSalon") : t("payAtSalon")}</li>
        {offer?.options.some((o) => o.service.priceFrom) && <li>{t("priceFromNote")}</li>}
      </ul>
    </div>
  );
}

/** The inline summary on phones, where there is no room for the side panel. */
function Summary({ who, offer, startAt, timezone }: { who?: Who; offer: Offer; startAt?: string; timezone: string }) {
  const f = useFormat();
  const t = useTranslations("booking");
  const text = useOfferText();
  const designer = namedDesigner(who, offer);
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg bg-butter px-5 py-4 lg:hidden">
      <div className="grid gap-0.5">
        <span className="font-medium">
          {t.rich("serviceWith", {
            service: offer.name,
            designer: designer ? designer.displayName : t("anyone.short"),
            muted: (chunks) => <span className="text-muted-foreground">{chunks}</span>,
          })}
        </span>
        <span className="text-sm text-muted-foreground">
          {text.duration(offer)}
          {startAt ? ` · ${f.inTz(startAt, timezone)}` : ""}
        </span>
      </div>
      <span className="tabular-nums">{text.price(offer)}</span>
    </div>
  );
}

function BackButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="-ml-3 inline-flex h-10 items-center gap-1.5 justify-self-start rounded-full px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <ArrowLeft aria-hidden className="size-4" />
      {children}
    </button>
  );
}

/** The options a choice can be booked through: one named person, or everyone in the merged line. */
const serviceIdsOf = (offer: Offer) => offer.options.map((o) => o.service.id);

function TimePicker({
  salon,
  access,
  who,
  offer,
  onBack,
  onPick,
}: {
  salon: PublicSalon;
  access: Access;
  who?: Who;
  offer: Offer;
  onBack: () => void;
  onPick: (startAt: string) => void;
}) {
  const f = useFormat();
  const t = useTranslations("booking");
  const from = useMemo(() => todayIn(salon.timezone), [salon.timezone]);
  const [date, setDate] = useState(from);
  const [only] = offer.options;

  const availability = useQuery({
    queryKey: ["public-availability", salon.slug, ...serviceIdsOf(offer), from],
    queryFn: () =>
      api<AvailabilityResponse>(
        offer.options.length === 1
          ? `/public/salons/${salon.slug}/availability?designerId=${only.designer.id}&serviceId=${only.service.id}&from=${from}&days=${DAYS_SHOWN}${inviteParam(access)}`
          : `/public/salons/${salon.slug}/availability/any?serviceIds=${serviceIdsOf(offer).join(",")}&from=${from}&days=${DAYS_SHOWN}${inviteParam(access)}`,
      ),
    staleTime: 15_000,
  });

  const days = availability.data?.days ?? [];
  const selected = days.find((d) => d.date === date);
  const firstOpen = days.find((d) => d.slots.length > 0)?.date;

  return (
    <div className="grid gap-8 animate-in fade-in duration-300">
      <BackButton onClick={onBack}>{t("back.allServices")}</BackButton>
      <Summary who={who} offer={offer} timezone={salon.timezone} />

      <div className="grid gap-4">
        <h2 className="text-2xl">{t("time.pickDay")}</h2>
        <div className="-mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-2">
          {Array.from({ length: DAYS_SHOWN }, (_, i) => addDays(from, i)).map((d) => {
            const count = days.find((x) => x.date === d)?.slots.length ?? 0;
            const active = d === date;
            // Asked for as parts, never split out of a formatted string: the
            // comma the old code cut on does not exist in every language.
            const { weekday, rest } = f.localDateParts(d);
            return (
              <button
                key={d}
                type="button"
                onClick={() => setDate(d)}
                disabled={availability.isSuccess && count === 0}
                aria-pressed={active}
                className={cn(
                  "grid min-w-[4.75rem] shrink-0 snap-start gap-0.5 rounded-2xl border px-3 py-3 text-center text-sm transition-colors",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  // The selected day is a pill toggle, so it takes the navy pair (DESIGN.md "Primary").
                  // A selected day stays solid even when closed (today after hours): faded navy reads as grey mush.
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-input bg-card hover:border-foreground disabled:opacity-40 disabled:hover:border-input",
                  "disabled:cursor-not-allowed",
                )}
              >
                <span className="text-xs uppercase tracking-wide opacity-80">{weekday}</span>
                <span className="font-medium">{rest}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-4">
        <h2 className="text-2xl">{t("time.pickTime")}</h2>
        {/* One polite announcement for what the time list now shows, since picking a day changes it silently. */}
        <p role="status" className="sr-only">
          {availability.isPending
            ? t("time.checking")
            : selected
              ? selected.slots.length
                ? t("time.announce", { count: selected.slots.length, date: f.localDate(date) })
                : t("time.nothingOpen")
              : ""}
        </p>
        {availability.isPending && (
          <div aria-hidden className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
            {Array.from({ length: 10 }, (_, i) => (
              <div key={i} className="h-12 animate-pulse rounded-full bg-muted" />
            ))}
          </div>
        )}
        {availability.isError && <p className="text-destructive">{t("time.loadError")}</p>}
        {selected && selected.slots.length === 0 && (
          <div className="grid justify-items-start gap-4 rounded-lg bg-lavender px-6 py-6">
            <p>{t("time.nothingOpen")}</p>
            {firstOpen && firstOpen !== date && (
              <Button variant="outline" className={outlinePillSm} onClick={() => setDate(firstOpen)}>
                {t("time.jumpTo", { date: f.localDate(firstOpen) })}
              </Button>
            )}
          </div>
        )}
        {selected && selected.slots.length > 0 && (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
            {selected.slots.map((s) => (
              <Button
                key={s.startAt}
                variant="outline"
                size="lg"
                className={cn(outlinePillSm, "h-12 border-input text-base tabular-nums dark:border-input")}
                onClick={() => onPick(s.startAt)}
              >
                {f.minutes(s.startMinutes)}
              </Button>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground lg:hidden">{t("summary.timezone", { tz: f.timezone(salon.timezone) })}</p>
      </div>
    </div>
  );
}

function Details({
  salon,
  who,
  offer,
  startAt,
  access,
  onBack,
  onDone,
}: {
  salon: PublicSalon;
  who?: Who;
  offer: Offer;
  startAt: string;
  access: Access;
  onBack: () => void;
  onDone: (appt: CustomerAppointment, email: string) => void;
}) {
  const { user } = useAuth();
  const t = useTranslations("booking");
  const locale = useLocale() as Locale;
  const text = useOfferText();
  const deposit = text.deposit(offer);
  // A personal invitation was sent to one address and only books with it, so that address is fixed here.
  const invitedEmail = access?.invited.kind === "PERSONAL" ? access.invited.email : null;
  const [name, setName] = useState(user?.name ?? access?.invited.name ?? "");
  const [email, setEmail] = useState(user?.email ?? invitedEmail ?? "");
  const [phone, setPhone] = useState("");
  const [smsConsent, setSmsConsent] = useState(false);
  const [notes, setNotes] = useState("");
  const [robotToken, setRobotToken] = useState<string | null>(null);
  // Remounting the widget gives a fresh check: Turnstile tokens are single use, so any failed attempt needs one.
  const [robotKey, setRobotKey] = useState(0);
  const accountMismatch = Boolean(user && invitedEmail && user.email.toLowerCase() !== invitedEmail.toLowerCase());

  // One option books that person; several ask the server to pick whoever is free.
  const book = useMutation({
    mutationFn: (input: Omit<BookAppointmentInput, "designerId" | "serviceId">) => {
      const [only] = offer.options;
      return offer.options.length === 1
        ? api<CustomerAppointment>(`/public/salons/${salon.slug}/appointments`, {
            method: "POST",
            json: { ...input, designerId: only.designer.id, serviceId: only.service.id } satisfies BookAppointmentInput,
          })
        : api<CustomerAppointment>(`/public/salons/${salon.slug}/appointments/any`, {
            method: "POST",
            json: { ...input, serviceIds: serviceIdsOf(offer) } satisfies BookAnyAppointmentInput,
          });
    },
    onSuccess: (appt) => {
      // A deposit is paid on Stripe's page; the booking is held until it comes back.
      if (appt.checkoutUrl) window.location.assign(appt.checkoutUrl);
      else onDone(appt, user?.email ?? email.trim());
    },
    onError: (error) => {
      setRobotToken(null);
      setRobotKey((k) => k + 1);
      // Take the person to the first field the server refused.
      const issues = error instanceof ApiError ? error.issues : [];
      const bad = (["name", "email", "phone"] as const).find((k) => issues.some((i) => i.path === `customer.${k}` || i.path === k));
      if (bad) document.getElementById(`bk-${bad}`)?.focus();
    },
  });

  const err = book.error instanceof ApiError ? book.error : null;
  const fieldError = (path: string) => err?.issues.find((i) => i.path === `customer.${path}` || i.path === path)?.message;

  return (
    <div className="grid gap-8 animate-in fade-in duration-300">
      <BackButton onClick={onBack}>{t("back.changeTime")}</BackButton>
      <Summary who={who} offer={offer} startAt={startAt} timezone={salon.timezone} />
      <section aria-labelledby="bk-title" className="grid gap-6 rounded-lg bg-muted px-6 py-8 md:p-10">
        <div className="grid gap-1.5">
          <h2 id="bk-title" className="text-[28px] leading-[1.3]">
            {t("details.title")}
          </h2>
          <p className="text-muted-foreground">{user ? t("details.bookingAs", { email: user.email }) : t("details.noAccount")}</p>
        </div>
        <form method="post"
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            book.mutate({
              startAt,
              customer: {
                name: name.trim(),
                email: email.trim(),
                phone: phone.trim(),
                smsConsent: SMS_PROGRAM_ENABLED && phone.trim() ? smsConsent : undefined,
              },
              notes: notes.trim() || undefined,
              invite: access?.token,
              turnstileToken: robotToken ?? undefined,
              locale,
            });
          }}
        >
          {accountMismatch && <p className="rounded-lg bg-butter p-4 text-sm">{t("invite.wrongAccount", { email: invitedEmail ?? "" })}</p>}
          <div className="grid gap-2">
            <Label htmlFor="bk-name">{t("details.name")}</Label>
            <Input
              id="bk-name"
              {...invalidProps("bk-name", fieldError("name"))}
              className={pillInput}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              required
            />
            <FieldError id={errorId("bk-name")} message={fieldError("name")} />
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="bk-email">{t("details.email")}</Label>
              <Input
                id="bk-email"
                {...invalidProps("bk-email", fieldError("email"))}
                className={pillInput}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
                disabled={Boolean(user) || Boolean(invitedEmail)}
              />
              <FieldError id={errorId("bk-email")} message={fieldError("email")} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="bk-phone">{t("details.phone")}</Label>
              <Input
                id="bk-phone"
                aria-describedby="bk-phone-hint"
                {...invalidProps("bk-phone", fieldError("phone"))}
                className={pillInput}
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                autoComplete="tel"
                required
              />
              <p id="bk-phone-hint" className="text-sm text-muted-foreground">
                {t("details.phoneHint")}
              </p>
              <FieldError id={errorId("bk-phone")} message={fieldError("phone")} />
            </div>
          </div>
          {/* Off until A2P 10DLC approval; see SMS_PROGRAM_ENABLED. */}
          {SMS_PROGRAM_ENABLED && <SmsConsent checked={smsConsent} onChange={setSmsConsent} hasPhone={Boolean(phone.trim())} />}
          <div className="grid gap-2">
            <Label htmlFor="bk-notes">{t("details.notes")}</Label>
            {/* Not a pill: a multi-line field in a full capsule clips its corners. */}
            <Textarea
              id="bk-notes"
              rows={2}
              className="rounded-3xl bg-card px-6 py-3 text-base md:text-base dark:bg-card"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
          {TURNSTILE_SITE_KEY && <Turnstile key={robotKey} siteKey={TURNSTILE_SITE_KEY} onToken={setRobotToken} />}
          {deposit && <DepositTerms salon={salon} amount={deposit} />}
          {err && !err.issues.length && <FieldError message={err.message} />}
          <Button
            type="submit"
            size="lg"
            className={cn(pillButton, "w-full text-base")}
            disabled={book.isPending || book.isSuccess || accountMismatch || Boolean(TURNSTILE_SITE_KEY && !robotToken)}
          >
            {book.isPending || (book.isSuccess && deposit)
              ? t("details.submitting")
              : deposit
                ? t("deposit.submit", { amount: deposit })
                : t("details.submit")}
          </Button>
          <p className="text-xs text-muted-foreground">{t("summary.cancellation", { hours: salon.cancelWindowHours })}</p>
        </form>
      </section>
    </div>
  );
}

function Confirmation({ appt, email }: { appt: CustomerAppointment; email: string }) {
  const f = useFormat();
  const { user } = useAuth();
  const t = useTranslations("booking.done");
  const pending = useTranslations("booking.pending");
  const ref = useFocusOnChange(appt.status, { onMount: true });
  // Held, not booked: the slot is the guest's for BOOKING_CONFIRM_MINUTES, until they click the emailed link.
  if (appt.status === "PENDING") {
    return (
      <div ref={ref} data-component="BookingPending" className="grid max-w-2xl gap-6 rounded-lg bg-lavender px-6 py-10 animate-in fade-in slide-in-from-bottom-3 duration-500 md:p-16">
        <span className="grid size-12 place-items-center rounded-full bg-foreground text-background">
          <Mail aria-hidden className="size-6" />
        </span>
        <div className="grid gap-2">
          <h2 className="text-4xl leading-[1.2] md:text-5xl">{pending("title")}</h2>
          <p className="text-lg text-body">
            {pending("summary", { service: appt.serviceName, designer: appt.designerName, salon: appt.salon.name })}
          </p>
        </div>
        <p className="text-3xl font-semibold tracking-[-0.02em]">{f.inTz(appt.startAt, appt.salon.timezone, "dateTimeLong")}</p>
        <p className="text-body">
          {pending.rich("body", {
            email,
            time: appt.confirmBy ? f.inTz(appt.confirmBy, appt.salon.timezone) : "",
            b: (chunks) => <span className="font-medium text-foreground">{chunks}</span>,
          })}
        </p>
        <p className="text-sm text-muted-foreground">{pending("spam")}</p>
      </div>
    );
  }
  return (
    <div ref={ref} data-component="BookingConfirmed" className="grid items-center gap-6 rounded-lg bg-butter px-6 py-10 animate-in fade-in slide-in-from-bottom-3 duration-500 md:grid-cols-[minmax(0,1fr)_auto] md:gap-12 md:p-16">
      <div className="grid max-w-2xl gap-6">
        <span className="grid size-12 place-items-center rounded-full bg-foreground text-background">
          <Check aria-hidden className="size-6" />
        </span>
        <div className="grid gap-2">
          <h2 className="text-4xl leading-[1.2] md:text-5xl">{t("title")}</h2>
          <p className="text-lg text-body">
            {t("summary", {
              service: appt.serviceName,
              designer: appt.designerName,
              salon: appt.salon.name,
            })}
          </p>
        </div>
        {/* A time, so Geist: DESIGN.md keeps numbers out of the serif. */}
        <p className="text-3xl font-semibold tracking-[-0.02em]">{f.inTz(appt.startAt, appt.salon.timezone, "dateTimeLong")}</p>
        <p className="text-body">
          {appt.deposit?.status === "PAID"
            ? t("depositPaid", { deposit: f.cents(appt.deposit.cents), rest: f.servicePrice(Math.max(0, appt.priceCents - appt.deposit.cents), appt.priceFrom) })
            : t("payAtSalon", { price: f.servicePrice(appt.priceCents, appt.priceFrom) })}
          {appt.cancellableUntil && (
            <>
              {" "}
              {t("cancelUntil", {
                time: f.inTz(appt.cancellableUntil, appt.salon.timezone),
              })}
            </>
          )}
        </p>
        {appt.priceFrom && <p className="text-sm text-muted-foreground">{t("priceFromNote")}</p>}
        <AddToCalendar appt={appt} />
        {(appt.salon.phone || appt.salon.address) && (
          <div className="grid gap-2">
            <p className="text-body">{t("toChange", { salon: appt.salon.name })}</p>
            <BusinessContact phone={appt.salon.phone} address={appt.salon.address} />
          </div>
        )}
        <div className="grid gap-3 border-t border-border pt-6">
          {user ? (
            <>
              <Button size="lg" className={cn(pillButton, "justify-self-start text-base")} nativeButton={false} render={<Link href="/appointments" />}>
                {t("seeAppointments")}
              </Button>
              {/* Bookings are matched to an account by email only once that email is confirmed (see ownedBy). */}
              {!user.emailVerified && <p className="text-body">{t("confirmToSee", { email: user.email })}</p>}
            </>
          ) : (
            <p className="text-body">
              {t.rich("createAccount", {
                link: (chunks) => (
                  <Link href="/register?next=/appointments" className={textLink}>
                    {chunks}
                  </Link>
                ),
              })}
            </p>
          )}
        </div>
      </div>
      <Image
        src="/images/mona-hairflip.png"
        alt=""
        width={720}
        height={715}
        sizes="(min-width: 768px) 240px, 160px"
        className="m-auto h-auto w-40 md:w-60"
      />
    </div>
  );
}

type DepositReturn = { kind: "none" } | { kind: "settling" } | { kind: "settled"; appt: CustomerAppointment } | { kind: "released" };

/**
 * Back from Stripe's page. `?deposit=<session>` means it was paid (or should
 * have been): the API reads the session from Stripe and confirms the booking,
 * so the page need not wait for the webhook. A held booking that is somehow
 * still unpaid is asked again a few times. `?deposit_cancelled=<booking>`
 * means the client pressed back: the hold is given up at once. Either way the
 * parameter is dropped from the address, so a reload does not repeat it.
 */
function useDepositReturn(slug: string): DepositReturn {
  const params = useSearchParams();
  const session = params.get("deposit");
  const cancelled = params.get("deposit_cancelled");
  const [state, setState] = useState<DepositReturn>(session ? { kind: "settling" } : { kind: "none" });
  const started = useRef(false);

  useEffect(() => {
    if (started.current || (!session && !cancelled)) return;
    started.current = true;
    const url = new URL(window.location.href);
    url.searchParams.delete("deposit");
    url.searchParams.delete("deposit_cancelled");
    window.history.replaceState(null, "", url);

    if (cancelled) {
      void api(`/public/deposits/holds/${encodeURIComponent(cancelled)}/release`, { method: "POST" })
        .catch(() => undefined)
        .then(() => setState({ kind: "released" }));
      return;
    }
    let tries = 0;
    const settle = async (): Promise<void> => {
      try {
        const appt = await api<CustomerAppointment>(`/public/deposits/sessions/${encodeURIComponent(session!)}/settle`, { method: "POST" });
        if (appt.status === "PENDING" && tries++ < 5) {
          setTimeout(() => void settle(), 2000);
          return;
        }
        setState({ kind: "settled", appt });
      } catch {
        setState({ kind: "none" });
      }
    };
    void settle();
  }, [session, cancelled, slug]);

  return state;
}

/** The built-in rule, then the business's own words: what the client agrees to before paying. */
function DepositTerms({ salon, amount }: { salon: PublicSalon; amount: string }) {
  const t = useTranslations("booking.deposit");
  return (
    <div data-component="DepositTerms" className="grid gap-2 rounded-lg bg-lavender p-5 text-sm">
      <p className="font-medium">{t("title", { amount })}</p>
      <p className="text-body">{salon.cancelWindowHours > 0 ? t("rule", { hours: salon.cancelWindowHours }) : t("ruleNoWindow")}</p>
      {salon.depositPolicy && <p className="text-body">{t("policy", { salon: salon.name, policy: salon.depositPolicy })}</p>}
      <p className="text-muted-foreground">{t("stripe", { salon: salon.name })}</p>
    </div>
  );
}

/** Paid after the hold had already been released: nothing is booked and the money went straight back. */
function DepositRefunded({ appt }: { appt: CustomerAppointment }) {
  const f = useFormat();
  const t = useTranslations("booking.deposit");
  const ref = useFocusOnChange(appt.id, { onMount: true });
  return (
    <div ref={ref} data-component="DepositRefunded" className="grid max-w-2xl gap-4 rounded-lg bg-butter px-6 py-10 md:p-16">
      <h2 className="text-4xl leading-[1.2]">{t("refundedTitle")}</h2>
      <p className="text-lg text-body">{t("refundedBody", { amount: f.cents(appt.deposit?.cents ?? 0), service: appt.serviceName })}</p>
    </div>
  );
}
