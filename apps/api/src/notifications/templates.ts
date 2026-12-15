import { googleCalendarEventUrl, LEGAL, mapsHref, telHref } from '@reserivo/shared';
import type { NotificationEvent } from './notifications.types.js';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

/** Exported for the campaign template, which needs the same escaping but its own shell. */
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function when(startAt: string, timezone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: timezone,
    timeZoneName: 'short',
  }).format(new Date(startAt));
}

/**
 * Morrri v3 in an email: lavender page, white card, butter panel for Mona,
 * one navy pill button, serif headings (DESIGN.md). Email clients ignore
 * stylesheets and web fonts, so every style is inline, the layout is tables,
 * and the fonts fall back to what every machine has: Georgia stands in for
 * PP Kyoto, the system sans for Geist. The hex values are DESIGN.md's.
 */
const C = {
  page: '#e9e8fc', // lavender
  panel: '#fdfee9', // butter
  card: '#ffffff',
  navy: '#12122a',
  ink: '#15141f',
  body: '#45445a',
  muted: '#66657a',
  line: '#dcdbee',
  subtle: '#f8f8fc',
  borderStrong: '#85849a',
};
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const SERIF = "Newsreader,Georgia,'Times New Roman',serif";

/**
 * Which Mona goes on which email. Images are the small copies in
 * apps/web/public/images/email, loaded from WEB_URL. None on a cancellation or
 * a billing notice, where a cheerful cat would read wrong.
 *
 * Only drawings that fit any kind of business (2026-12-11): Morrri serves
 * small businesses of every kind and does not know which kind a business is,
 * so the hair-flip and scissors drawings are not used here.
 */
const ART: Partial<Record<NotificationEvent['type'], string>> = {
  'appointment.booked': 'mona-binoculars',
  'appointment.rescheduled': 'mona-binoculars',
  'appointment.confirm_request': 'mona-binoculars',
  'appointment.deposit_request': 'mona-binoculars',
  'appointment.reminder': 'mona-binoculars',
  'appointment.review_request': 'mona-binoculars',
  'booking.invite': 'mona-binoculars',
  'team.invite': 'mona-binoculars',
  'message.received': 'mona-binoculars',
  'auth.verify_email': 'mona-magnifier',
  'auth.password_reset': 'mona-magnifier',
  // Addressed to the business owner, as "whipping up" their business.
  'business.approved': 'mona-baker',
};

/**
 * The visit at a glance, for the emails a client opens on their way there:
 * when, what, where and how to reach the business, plus one-tap actions
 * (directions, call, add to calendar). Rows and actions appear only for what
 * the business has filled in.
 */
interface VisitDetails {
  rows: { label: string; value: string; href?: string }[];
  actions: { label: string; href: string }[];
}

function visitDetails(d: {
  salonName: string;
  designerName: string;
  serviceName: string;
  startAt: string;
  endAt?: string;
  timezone: string;
  salonPhone?: string | null;
  salonAddress?: string | null;
}): VisitDetails {
  const address = d.salonAddress?.replace(/\s*\n\s*/g, ', ') || null;
  const rows: VisitDetails['rows'] = [
    { label: 'When', value: when(d.startAt, d.timezone) },
    { label: 'What', value: `${d.serviceName} with ${d.designerName}` },
    { label: 'Where', value: address ? `${d.salonName}, ${address}` : d.salonName, href: address ? mapsHref(address) : undefined },
  ];
  if (d.salonPhone) rows.push({ label: 'Phone', value: d.salonPhone, href: telHref(d.salonPhone) });

  const actions: VisitDetails['actions'] = [];
  if (address) actions.push({ label: 'Get directions', href: mapsHref(address) });
  if (d.salonPhone) actions.push({ label: 'Call', href: telHref(d.salonPhone) });
  if (d.endAt) {
    actions.push({
      label: 'Add to Google Calendar',
      href: googleCalendarEventUrl({
        start: new Date(d.startAt),
        end: new Date(d.endAt),
        summary: `${d.serviceName} at ${d.salonName}`,
        description: [`With ${d.designerName}`, d.salonPhone && `Phone: ${d.salonPhone}`].filter(Boolean).join('\n'),
        location: address ?? d.salonName,
      }),
    });
  }
  return { rows, actions };
}

/** The same details for the plain-text part. */
function visitDetailsText(v: VisitDetails): string {
  return [
    ...v.rows.map((r) => `${r.label}: ${r.value}`),
    ...v.actions.map((a) => `${a.label}: ${a.href}`),
  ].join('\n');
}

function shell(
  ctx: { webUrl: string; art?: string },
  title: string,
  lines: string[],
  cta?: { label: string; href: string },
  unsubscribe?: { label: string; href: string; before: string; after: string },
  details?: VisitDetails,
): string {
  const img = (name: string) => `${ctx.webUrl}/images/email/${name}.png`;
  const p = (text: string) => `<p style="margin:0 0 14px;font:16px/1.55 ${SANS};color:${C.body}">${esc(text)}</p>`;
  const art = ctx.art
    ? `<tr><td style="padding:0 0 28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.panel};border-radius:20px"><tr><td align="center" style="padding:20px 0 12px"><img src="${img(ctx.art)}" width="130" height="140" alt="" style="display:block;width:130px;height:140px;object-fit:contain;border:0"></td></tr></table></td></tr>`
    : '';
  const button = cta
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:26px 0 4px"><tr><td style="border-radius:999px;background:${C.navy}"><a href="${esc(cta.href)}" style="display:inline-block;padding:14px 26px;border-radius:999px;font:600 15px ${SANS};color:#ffffff;text-decoration:none">${esc(cta.label)}</a></td></tr></table>`
    : '';
  const small = `font:13px/1.55 ${SANS};color:${C.muted}`;
  const visit = details
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 6px;background:${C.subtle};border:1px solid ${C.line};border-radius:16px">`
      + details.rows
        .map(
          (r, i) =>
            `<tr><td valign="top" style="width:72px;padding:${i ? 10 : 16}px 0 ${i === details.rows.length - 1 ? 16 : 0}px 18px;font:13px/1.5 ${SANS};color:${C.muted}">${esc(r.label)}</td>`
            + `<td style="padding:${i ? 10 : 16}px 18px ${i === details.rows.length - 1 ? 16 : 0}px 8px;font:600 15px/1.5 ${SANS};color:${C.ink}">`
            + (r.href ? `<a href="${esc(r.href)}" style="color:${C.ink};text-decoration:underline">${esc(r.value)}</a>` : esc(r.value))
            + `</td></tr>`,
        )
        .join('')
      + `</table>`
      + (details.actions.length
        ? `<p style="margin:12px 0 0">${details.actions
            .map(
              (a) =>
                `<a href="${esc(a.href)}" style="display:inline-block;margin:0 8px 8px 0;padding:9px 16px;border:1px solid ${C.borderStrong};border-radius:999px;font:600 14px ${SANS};color:${C.ink};text-decoration:none">${esc(a.label)}</a>`,
            )
            .join('')}</p>`
        : '')
    : '';
  const footer = [
    unsubscribe
      ? `<p style="margin:0 0 6px;${small}">${esc(unsubscribe.before)} <a href="${esc(unsubscribe.href)}" style="color:${C.muted}">${esc(unsubscribe.label)}</a></p><p style="margin:0 0 6px;${small}">${esc(unsubscribe.after)}</p>`
      : '',
    `<p style="margin:0;${small}">Sent with <a href="${esc(ctx.webUrl)}" style="color:${C.muted}">${esc(LEGAL.product)}</a>, online booking for small businesses.</p>`,
  ].join('');
  // The preview line inboxes show beside the subject: the first sentence after the greeting.
  const preheader = lines[1] ?? '';

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(title)}</title></head>`
    + `<body style="margin:0;padding:0;background:${C.page}">`
    + `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</div>`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.page}"><tr><td align="center" style="padding:32px 16px 40px">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">`
    + `<tr><td style="padding:0 4px 20px"><a href="${esc(ctx.webUrl)}"><img src="${img('morrri-wordmark')}" width="104" height="25" alt="${esc(LEGAL.product)}" style="display:block;border:0"></a></td></tr>`
    + `<tr><td style="background:${C.card};border-radius:24px;padding:28px 32px 32px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">`
    + art
    + `<tr><td><h1 style="margin:0 0 18px;font:500 30px/1.2 ${SERIF};letter-spacing:-0.01em;color:${C.ink}">${esc(title)}</h1>${lines.map(p).join('')}${visit}${button}</td></tr>`
    + `</table></td></tr>`
    + `<tr><td style="padding:20px 8px 0">${footer}</td></tr>`
    + `</table></td></tr></table></body></html>`;
}

/**
 * How to reach the business, for a client who needs to change a booking. Only
 * the lines the business filled in; nothing when it has neither, rather than
 * an empty heading.
 */
function contactLines(d: { salonName: string; salonPhone?: string | null; salonAddress?: string | null }): string[] {
  const lines: string[] = [];
  if (d.salonPhone) lines.push(`To change it, call ${d.salonName} at ${d.salonPhone}.`);
  if (d.salonAddress) lines.push(`Address: ${d.salonAddress.replace(/\s*\n\s*/g, ', ')}`);
  return lines;
}

/** One line on how to change a booking: call, when the business gave a number. */
function changeLine(d: { salonName: string; salonPhone?: string | null }): string[] {
  return d.salonPhone ? [`Need to change it? Call ${d.salonName} at ${d.salonPhone}.`] : [];
}

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/**
 * The deposit rule in words. It is generated from the same cancel window the
 * system enforces, so it can never promise a refund the system will not make;
 * the business's own text is added under it, never instead of it.
 */
export function depositRuleText(salonName: string, cancelWindowHours: number): string {
  const until = cancelWindowHours > 0 ? `at least ${cancelWindowHours} hour${cancelWindowHours === 1 ? '' : 's'} before` : 'before it starts';
  return `It's refunded in full if you cancel ${until}, or if ${salonName} cancels. It's kept if you cancel later or don't come, and it counts toward the price when you do.`;
}

/** What happened to the deposit, on a booked or canceled email. Nothing when there was none. */
function depositLines(type: 'booked' | 'cancelled', d: { salonName: string; deposit?: { cents: number; status: string } | null }): string[] {
  const dep = d.deposit;
  if (!dep) return [];
  if (dep.status === 'REFUNDED') return [`Your ${usd(dep.cents)} deposit has been refunded. It can take 5 to 10 business days to show on your statement.`];
  if (dep.status !== 'PAID') return [];
  return type === 'booked'
    ? [`Deposit paid: ${usd(dep.cents)}. It counts toward the price of your service.`]
    : [`Your ${usd(dep.cents)} deposit was kept, under ${d.salonName}'s cancellation policy.`];
}

/** Plain-text first; HTML is the same content with a button. */
export function render(event: NotificationEvent, webUrl: string): RenderedEmail {
  const wrap = (
    title: string,
    lines: string[],
    cta?: { label: string; href: string },
    unsubscribe?: { label: string; href: string; before: string; after: string },
    details?: VisitDetails,
  ) => shell({ webUrl, art: ART[event.type] }, title, lines, cta, unsubscribe, details);
  switch (event.type) {
    case 'appointment.booked': {
      const d = event.data;
      const details = visitDetails(d);
      const lines = [`Hi ${event.to.name},`, `You're booked at ${d.salonName}. Everything you need is below.`, ...depositLines('booked', d)];
      const cta = { label: 'See my appointments', href: `${webUrl}/appointments` };
      return {
        subject: `Booked: ${d.serviceName} at ${d.salonName}`,
        text: `${lines.join('\n\n')}\n\n${visitDetailsText(details)}\n\nManage it here: ${cta.href}`,
        html: wrap("You're booked", lines, cta, undefined, details),
      };
    }
    case 'appointment.rescheduled': {
      const d = event.data;
      const details = visitDetails(d);
      const change = !d.designerChanged
        ? 'has a new time'
        : d.timeChanged
          ? `has a new time and is now with ${d.designerName}`
          : `is now with ${d.designerName}, at the same time`;
      const lines = [`Hi ${event.to.name},`, `Your ${d.serviceName} at ${d.salonName} ${change}. Here are the updated details.`];
      const cta = { label: 'See my appointments', href: `${webUrl}/appointments` };
      return {
        subject: `${d.designerChanged ? 'Updated' : 'New time'}: ${d.serviceName} at ${d.salonName}`,
        text: `${lines.join('\n\n')}\n\n${visitDetailsText(details)}\n\n${cta.href}`,
        html: wrap(d.designerChanged ? 'Your appointment changed' : 'Your appointment moved', lines, cta, undefined, details),
      };
    }
    case 'appointment.cancelled': {
      const d = event.data;
      const at = when(d.startAt, d.timezone);
      const lines = [`Hi ${event.to.name},`, `Your ${d.serviceName} with ${d.designerName} at ${d.salonName} on ${at} has been canceled.`, ...depositLines('cancelled', d)];
      const cta = { label: 'Book again', href: `${webUrl}/appointments` };
      return {
        subject: `Canceled: ${d.serviceName} at ${d.salonName}`,
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap('Appointment canceled', lines, cta),
      };
    }
    case 'appointment.reminder': {
      const d = event.data;
      const details = visitDetails(d);
      const days = Math.round(d.hoursBefore / 24);
      const heading =
        d.hoursBefore >= 24
          ? days === 1
            ? 'Your appointment is tomorrow'
            : `Your appointment is in ${days} days`
          : d.hoursBefore === 1
            ? 'Your appointment is in an hour'
            : `Your appointment is in ${d.hoursBefore} hours`;
      const lines = [
        `Hi ${event.to.name},`,
        `A reminder that you're booked at ${d.salonName}.`,
        // With a phone number, calling is the answer; the link only cancels, and only inside the window.
        ...(d.salonPhone ? changeLine(d) : ['Need to change it? Use the link below.']),
      ];
      const cta = { label: 'View or cancel', href: d.link };
      return {
        subject: `Reminder: ${d.serviceName} at ${d.salonName}`,
        text: `${lines.join('\n\n')}\n\n${visitDetailsText(details)}\n\n${cta.href}`,
        html: wrap(heading, lines, cta, undefined, details),
      };
    }
    case 'auth.verify_email': {
      const hours = Math.round(event.data.expiresInMinutes / 60);
      const lines = [
        `Hi ${event.to.name},`,
        'Confirm this address so we can show you your bookings and let businesses reach you.',
        `The link works once and expires in ${hours} hour${hours === 1 ? '' : 's'}.`,
      ];
      const cta = { label: 'Confirm my email', href: event.data.link };
      return {
        subject: 'Confirm your email · Morrri',
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap('Confirm your email', lines, cta),
      };
    }
    case 'auth.password_reset': {
      const lines = [
        `Hi ${event.to.name},`,
        `Use the link below to choose a new password. It works once and expires in ${event.data.expiresInMinutes} minutes.`,
        'If you did not ask for this, you can ignore this email — nothing has changed.',
      ];
      const cta = { label: 'Choose a new password', href: event.data.link };
      return {
        subject: 'Reset your Morrri password',
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap('Reset your password', lines, cta),
      };
    }
    case 'appointment.deposit_request': {
      const d = event.data;
      const lines = [
        `Hi ${event.to.name},`,
        `${d.salonName} asks for a ${usd(d.amountCents)} deposit for your ${d.serviceName} with ${d.designerName}.`,
        when(d.startAt, d.timezone),
        depositRuleText(d.salonName, d.cancelWindowHours),
        ...(d.depositPolicy ? [`From ${d.salonName}: ${d.depositPolicy}`] : []),
        `Payment goes to ${d.salonName} and is processed securely by Stripe.`,
        ...contactLines(d),
      ];
      const cta = { label: `Pay ${usd(d.amountCents)} deposit`, href: d.link };
      return {
        subject: `Deposit for your appointment at ${d.salonName}`,
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap('Your deposit', lines, cta),
      };
    }
    case 'appointment.confirm_request': {
      const d = event.data;
      const lines = [
        `Hi ${event.to.name},`,
        `Please confirm your booking for ${d.serviceName} with ${d.designerName} at ${d.salonName}.`,
        when(d.startAt, d.timezone),
        `We're holding this time for ${d.expiresInMinutes} minutes. If it isn't confirmed by then, it's released for someone else.`,
        "If you didn't make this booking, ignore this email and nothing will happen.",
      ];
      const cta = { label: 'Confirm my booking', href: d.link };
      return {
        subject: `Confirm your booking at ${d.salonName}`,
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap('Confirm your booking', lines, cta),
      };
    }
    case 'appointment.review_request': {
      const d = event.data;
      const day = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: d.timezone }).format(new Date(d.startAt));
      const lines = [
        `Hi ${event.to.name},`,
        `Thanks for visiting ${d.salonName}. How was your ${d.serviceName} with ${d.designerName} on ${day}?`,
        'Four quick ratings, one tap each: the quality of the work, how friendly they were, whether it was worth the price, and whether things ran on time.',
        'Your name is never shown with your rating. You can change it any time from this link.',
      ];
      const cta = { label: `Rate ${d.designerName}`, href: d.link };
      const footer = `Don’t want emails like this from ${d.salonName}? Unsubscribe: ${d.unsubscribeLink}\n\n${LEGAL.legalName}, ${LEGAL.address}`;
      return {
        subject: `How was your visit to ${d.salonName}?`,
        text: `${lines.join('\n\n')}\n\n${cta.href}\n\n${footer}`,
        html: wrap(`How was ${d.designerName}?`, lines, cta, {
          label: 'Unsubscribe',
          href: d.unsubscribeLink,
          before: `Don’t want emails like this from ${d.salonName}?`,
          after: `${LEGAL.legalName}, ${LEGAL.address}`,
        }),
      };
    }
    case 'booking.invite': {
      const d = event.data;
      const lines = [
        `Hi ${event.to.name},`,
        `${d.salonName} has invited you to book an appointment online.`,
        d.expiresAt
          ? `This invitation is just for you and works once, until ${new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: d.timezone }).format(new Date(d.expiresAt))}.`
          : 'This invitation is just for you and works once.',
      ];
      const cta = { label: 'Book an appointment', href: d.link };
      return {
        subject: `${d.salonName} invited you to book`,
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap(`Book with ${d.salonName}`, lines, cta),
      };
    }
    case 'team.invite': {
      const d = event.data;
      const until = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: d.timezone }).format(new Date(d.expiresAt));
      const lines = [
        `Hi ${event.to.name},`,
        `${d.inviterName} has invited you to join the team at ${d.salonName} on Morrri, where you'll see your schedule, clients and messages.`,
        `Accept with an account that uses this email address. If you don't have one yet, you can create it from the link. The invitation works once, until ${until}.`,
        'Not expecting this? You can ignore this email and nothing will change.',
      ];
      const cta = { label: `Join ${d.salonName}`, href: d.link };
      return {
        subject: `${d.inviterName} invited you to join ${d.salonName} on Morrri`,
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap(`Join ${d.salonName}`, lines, cta),
      };
    }
    case 'business.approved': {
      const lines = [
        `Hi ${event.to.name},`,
        `You're approved to set up ${event.data.businessName} on Morrri.`,
        'The details you sent are filled in already. Choose a booking link and a time zone, and your booking page is ready to share.',
      ];
      const cta = { label: 'Set up my business', href: event.data.link };
      return {
        subject: `${event.data.businessName} is approved · Morrri`,
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap("You're approved", lines, cta),
      };
    }
    case 'billing.price_change': {
      const d = event.data;
      const date = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: d.timezone }).format(new Date(d.endsAt));
      const price = `$${(d.priceCents / 100).toFixed(2)}`;
      const lines = [
        `Hi ${event.to.name},`,
        `The discounted price on ${d.businessName}'s Morrri subscription ends on ${date}. From the next renewal after that, the subscription is ${price} a month (plus any sales tax), charged to the card on file, until you cancel.`,
        'You don’t need to do anything to continue. To cancel before the price changes, or to update your card, open Billing in your business settings and choose Manage billing. If you cancel, the subscription runs to the end of the period already paid for.',
      ];
      const cta = { label: 'Open Billing', href: d.link };
      return {
        subject: `Your Morrri price changes on ${date}`,
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap('Your price is about to change', lines, cta),
      };
    }
    case 'billing.plan_change': {
      const d = event.data;
      const date = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: d.timezone }).format(new Date(d.effectiveAt));
      const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
      const direction = d.priceCents < d.oldPriceCents ? 'goes down' : d.priceCents > d.oldPriceCents ? 'goes up' : 'stays the same';
      const lines = [
        `Hi ${event.to.name},`,
        `Morrri now has three plans, priced by how many people take appointments: Solo (1 person), Team (2 to 9) and Studio (10 or more). The single ${usd(d.oldPriceCents)} plan ${d.businessName} is on is being retired.`,
        `For the size of your team today, ${d.businessName} moves to the ${d.planName} plan at ${usd(d.priceCents)} a month, so your price ${direction}. The change applies from your first renewal on or after ${date}; until then nothing changes, and nothing is charged for the switch itself.`,
        'Everything you use today stays included. If the new plan isn’t right for you, you can cancel before that date from Billing in your business settings, under Manage billing, and the subscription simply runs to the end of the month already paid for.',
      ];
      const cta = { label: 'Open Billing', href: d.link };
      return {
        subject: `Your Morrri plan changes on ${date}`,
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap('Your plan is changing', lines, cta),
      };
    }
    case 'message.received': {
      const d = event.data;
      // Deliberately no message body: the email is a nudge, the conversation lives in the app.
      const lines = [`Hi ${event.to.name},`, `${d.fromName} sent you a message at ${d.salonName}.`];
      const cta = { label: 'Open the conversation', href: d.link };
      return {
        subject: `New message from ${d.fromName} · ${d.salonName}`,
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap('New message', lines, cta),
      };
    }
  }
}
