import { INTRO_MONTHS, INTRO_OFFER_ADVERTISED, INTRO_PRICE_CENTS, LEGAL, PLANS, SMS_PROGRAM_ENABLED } from "@reserivo/shared";
import { SITE_ORIGIN } from "@/lib/site";

/**
 * /llms.txt: what Morrri is, in plain Markdown, for AI assistants and agents
 * (the llmstxt.org convention). A model answering "what is Morrri?" or "how
 * much does it cost?" reads this instead of piecing it together from rendered
 * pages.
 *
 * Every claim here is either made on the home and pricing pages or is a
 * shipped feature (calendar feeds, "anyone available", the four languages);
 * nothing is promised that the product does not do. The prices come from the
 * same constants as checkout and Terms section 8, so this
 * cannot advertise a price Stripe will not charge. Change the product's
 * positioning or pricing copy and change this in the same commit.
 *
 * Served as text/plain: the convention's own examples are, and it is what
 * every crawler and browser displays without a download prompt.
 */
export const dynamic = "force-static";

const usd = (cents: number) => `$${cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2)}`;

function body(): string {
  const p = LEGAL.product;
  const intro = INTRO_OFFER_ADVERTISED
    ? `\nLaunch offer: every plan is ${usd(INTRO_PRICE_CENTS)}/month for the first ${INTRO_MONTHS} months, then the plan's regular price. It is applied automatically at checkout. A promo code replaces it rather than stacking with it.\n`
    : "";
  const reminders = SMS_PROGRAM_ENABLED
    ? "Every booking gets a confirmation email straight away and a reminder before the appointment. Clients who give a mobile number and tick the opt-in box can get a booking confirmation and the reminder by text message (booking confirmations and reminders only, never marketing)."
    : "Every booking gets a confirmation email straight away and a reminder email before the appointment.";

  return `# ${p}

> ${p} is online appointment booking software for small businesses in the United States that take appointments. Each business gets its own booking page at ${SITE_ORIGIN.replace("https://", "")}/your-business, where clients book for free without an account, and the team manages the day from one shared calendar.

${p} sells software to businesses. It is not the business a client books with, and it takes no cut of bookings.

## How it works

- A business signs up, adds its team, services, prices and opening hours, and shares its booking link.
- Clients pick a service, a team member (or "anyone available") and a time on that page. No account is needed to book, and ${p} never charges clients. A business may choose to ask for a deposit on some services, paid to the business itself.
- The team sees every booking on one calendar. Double bookings are prevented before they happen, and staff can add walk-ins by hand.
- ${reminders}

## Features (every plan includes all of them)

- A booking page per business, at an address that can be printed on a card
- Every team member with their own schedule, hours and services
- Unlimited bookings and clients
- Confirmation and reminder emails for every booking
- Client records with notes, tags and visit history; contact details are visible to managers only
- Messaging between clients and the business without either side sharing a phone number
- Mona, an AI assistant for business staff that looks things up, books appointments and helps set the business up
- Calendar subscription feeds for Google Calendar, Apple Calendar and Outlook
- Available in English, Korean, Simplified Chinese and Spanish

## Pricing

Plans are priced by how many people take appointments. Every plan has every feature, with no setup fees and no per-booking fees. Managers and front-desk staff who do not take appointments are always free. Cancel anytime.

- Solo: ${usd(PLANS.SOLO.priceCents)}/month, 1 person taking appointments
- Team: ${usd(PLANS.TEAM.priceCents)}/month, 2 to 9 people taking appointments
- Studio: ${usd(PLANS.STUDIO.priceCents)}/month, 10 or more people taking appointments
${intro}
Clients never pay ${p} anything.

## Getting started

Create an account at ${SITE_ORIGIN}/register, then email ${LEGAL.supportEmail} to have it approved for a business. Team members join by invitation from their business and need no approval.

## Links

- [Home](${SITE_ORIGIN}/): what ${p} does
- [Pricing](${SITE_ORIGIN}/pricing): plans, launch offer and billing questions
- [Terms of Service](${SITE_ORIGIN}/terms)
- [Privacy Policy](${SITE_ORIGIN}/privacy)
- [Accessibility statement](${SITE_ORIGIN}/accessibility)

## Contact

${p} is operated by ${LEGAL.legalName}, ${LEGAL.address}. Email ${LEGAL.supportEmail} with questions about the service or an account. To change or cancel a specific appointment, contact the business it was booked with: their phone number and address are on their booking page and in the confirmation email.
`;
}

export function GET() {
  return new Response(body(), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
