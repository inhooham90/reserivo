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

function wrap(title: string, lines: string[], cta?: { label: string; href: string }): string {
  const body = lines.map((l) => `<p style="margin:0 0 12px;font:15px/1.5 -apple-system,Segoe UI,sans-serif;color:#2a2622">${esc(l)}</p>`).join('');
  const button = cta
    ? `<p style="margin:20px 0 0"><a href="${esc(cta.href)}" style="display:inline-block;padding:10px 16px;border-radius:8px;background:#b5563b;color:#fff;text-decoration:none;font:600 14px -apple-system,Segoe UI,sans-serif">${esc(cta.label)}</a></p>`
    : '';
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#faf8f4"><div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #e9e3da;border-radius:12px;padding:28px"><h1 style="margin:0 0 16px;font:600 22px Georgia,serif;color:#2a2622">${esc(title)}</h1>${body}${button}</div></body></html>`;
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

/** What happened to the deposit, on a booked or cancelled email. Nothing when there was none. */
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
  switch (event.type) {
    case 'appointment.booked': {
      const d = event.data;
      const at = when(d.startAt, d.timezone);
      const lines = [`Hi ${event.to.name},`, `You're booked for ${d.serviceName} with ${d.designerName} at ${d.salonName}.`, at, ...depositLines('booked', d), ...contactLines(d)];
      const cta = { label: 'See my appointments', href: `${webUrl}/appointments` };
      return {
        subject: `Booked: ${d.serviceName} at ${d.salonName}`,
        text: `${lines.join('\n\n')}\n\nManage it here: ${cta.href}`,
        html: wrap("You're booked", lines, cta),
      };
    }
    case 'appointment.rescheduled': {
      const d = event.data;
      const at = when(d.startAt, d.timezone);
      const lines = [`Hi ${event.to.name},`, `Your ${d.serviceName} with ${d.designerName} at ${d.salonName} has a new time:`, at, ...contactLines(d)];
      const cta = { label: 'See my appointments', href: `${webUrl}/appointments` };
      return {
        subject: `New time: ${d.serviceName} at ${d.salonName}`,
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap('Your appointment moved', lines, cta),
      };
    }
    case 'appointment.cancelled': {
      const d = event.data;
      const at = when(d.startAt, d.timezone);
      const lines = [`Hi ${event.to.name},`, `Your ${d.serviceName} with ${d.designerName} at ${d.salonName} on ${at} has been cancelled.`, ...depositLines('cancelled', d)];
      const cta = { label: 'Book again', href: `${webUrl}/appointments` };
      return {
        subject: `Cancelled: ${d.serviceName} at ${d.salonName}`,
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap('Appointment cancelled', lines, cta),
      };
    }
    case 'appointment.reminder': {
      const d = event.data;
      const at = when(d.startAt, d.timezone);
      const lead = d.hoursBefore >= 24 ? `${Math.round(d.hoursBefore / 24)} day` : `${d.hoursBefore} hour`;
      const lines = [
        `Hi ${event.to.name},`,
        `A reminder that you're booked for ${d.serviceName} with ${d.designerName} at ${d.salonName}.`,
        at,
        // With a phone number, calling is the answer; the link only cancels, and only inside the window.
        ...(d.salonPhone ? contactLines(d) : ['Need to change it? Use the link below.', ...contactLines(d)]),
      ];
      const cta = { label: 'View or cancel', href: d.link };
      return {
        subject: `Reminder: ${d.serviceName} at ${d.salonName}`,
        text: `${lines.join('\n\n')}\n\n${cta.href}`,
        html: wrap(`Your appointment is in about a ${lead}`, lines, cta),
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
