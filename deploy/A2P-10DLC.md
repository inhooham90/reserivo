# A2P 10DLC campaign registration

> **The SMS program was switched on 2026-12-08** (`SMS_PROGRAM_ENABLED = true`
> in `packages/shared/src/legal.ts`) so a reviewer can find `/sms` from the site
> root and see the live checkbox. No text is sent until `TWILIO_ACCOUNT_SID` and
> the other Twilio vars are set on the API, and **they stay unset until the
> campaign is approved**: traffic on an unregistered number is blocked (Twilio
> error 30034). Consent ticked in the meantime is recorded and honoured once
> texts start.

What is filed with Twilio for the campaign, kept here so it can be diffed against
the texts it has to agree with: the consent checkbox
(`apps/web/src/components/booking/sms-consent.tsx`), the "Text messages"
section of the privacy policy, section 6 of the terms, and the message body
built in `RemindersService.smsBody`. Change one and change them all.

**The product was renamed from Reserivo to Morrri in September 2026**, before the
campaign was resubmitted, because the old name was too close to an existing
business. Everything below is written for the new name. The brand on file is
the legal entity (Akkija and its EIN), which the rename does not touch; if
Morrri is registered as a DBA, add it to the brand. Resubmit only once
`https://morrri.com` is live, because the reviewer opens every URL here.

## Why the first submission was rejected (error 30909, September 2026)

> CTA Verification Issue: We were unable to verify your Call-to-Action (CTA) or
> message flow from the submitted information.

The opt-in was real and compliant, but unreachable. The checkbox lives on the
last step of a business's booking page — pick team member and service, pick a
time, *then* fill in details — under `/{slug}`, where `{slug}` is a particular
business. A reviewer given `morrri.com` landed on a marketing page for salon
owners (as the home page then read) that never mentioned text messages and
linked to no booking page, so there was no path from the submitted URL to the consent language. Nothing was wrong with the flow;
it simply could not be found.

**The fix is `https://morrri.com/sms`** — public, no login, linked from the
home page and from the footer of the home page and every business booking page. It describes every opt-in
path in full and renders the same checkbox component the booking form uses, so
what a reviewer reads cannot drift from what a client sees.

## Campaign fields

**Amended 2026-12-14 for the booking text.** A text now goes out once, when an
online booking is confirmed (`RemindersService.sendBookingText`), so the
campaign covers booking confirmations as well as reminders and the frequency
becomes "up to 3 messages per appointment". The description, the checkbox
quote, the opt-out, the frequency, the samples and the HELP/STOP/START replies
below were changed together with the checkbox, `/sms`, the privacy policy and
terms section 6. **The text itself stays off** (`SMS_BOOKING_TEXT_ENABLED` in
`packages/shared/src/legal.ts`) until Twilio approves the amended campaign: the
website may describe more than is sent, never less.

**Wording updated 2026-09-26.** The product stopped saying "salon" and
"stylist": it now serves small businesses that take appointments, and the
person performing a service is a "team member". The campaign description,
message flow and opt-out below, the `/sms` page, the privacy policy and terms
section 6 were changed together. The consent checkbox and the sample messages
contained neither word and are unchanged. Any campaign already submitted with
the old wording must be amended in Twilio to match this text.

**Campaign type:** Low Volume Mixed if under ~6,000 messages/day, otherwise
Customer Care. Appointment reminders fit either.

**Declarations:** no embedded links, no embedded phone numbers, no age-gated
content, no direct lending, no affiliate marketing. All true of the bodies in
`RemindersService.smsBody` — adding a link to a reminder later makes the filing
wrong.

**Campaign description**

> Morrri is an online appointment booking service for small businesses that take
> appointments, such as salons, barbers, spas and studios. Businesses publish a
> public booking page; their clients book appointments on it. Messages are sent
> by Morrri on behalf of the business the client booked with.
> The only text messages sent are a booking confirmation and appointment
> reminders, to a client who booked an appointment and asked for texts. No
> marketing, promotional or sales messages are sent.

**Call-to-Action / Message Flow**

> End users opt in on the web, at the final step of a business's public booking
> page. The complete flow, and a reproduction of the consent checkbox itself, is
> published at https://morrri.com/sms — public, no login or payment required.
>
> Step by step: (1) The client opens the business's booking page, a public URL of
> the form https://morrri.com/{business}, shared by the business on its own
> website, business cards or social profiles. No account is required. (2) The
> client selects a team member and a service. (3) The client selects a date and
> time.
> (4) On the final step, "Your details", the client enters their name and email,
> and optionally a mobile number. (5) Directly below those fields is a single
> checkbox, never pre-ticked, which cannot be ticked until a mobile number has
> been entered. It reads: "Text me a booking confirmation and appointment
> reminders. Morrri booking confirmations and reminders only, never marketing.
> Up to 3 messages per appointment. Message and data rates may apply. Reply STOP to unsubscribe, HELP for help.
> See our Terms and Privacy Policy." — where Terms and Privacy Policy link to
> https://morrri.com/terms and https://morrri.com/privacy. (6) The client
> presses "Confirm booking". Consent is not a condition of booking: the
> appointment is made whether or not the box is ticked, and the date and time of
> consent are stored against the client's record.
>
> This is the only opt-in path. Numbers are never bought, rented or imported,
> and a business cannot add a number on a client's behalf. No mobile information
> will be shared with third parties or affiliates for marketing or promotional
> purposes. Text messaging opt-in data and consent are excluded from every kind of
> sharing this policy describes, and will not be shared with any third party.

**Opt-in URL:** `https://morrri.com/sms`
**Privacy policy:** `https://morrri.com/privacy` (SMS terms under "Text messages")
**Terms:** `https://morrri.com/terms`

**Opt-in keywords:** none — opt-in is web-only, via the checkbox above.

**Opt-out**

> Reply STOP to any message. Replying STOP ends messages immediately and clears
> the stored consent on the client's record, so nothing further is queued
> against it. A client can also untick the text message box the next time they book,
> or ask the business.

**Help**

> Reply HELP for help, or email team@morrri.com.

**Message frequency:** up to 3 messages per appointment booked. Not recurring.
The code holds to this whatever a business configures: one confirmation when the
booking is confirmed (claimed once, so it cannot repeat), and `smsLeads` in
`RemindersService` texts only reminders at most 24 hours out, at most the two
nearest the appointment, and drops a text more than an hour late.

**Sample messages** (the exact format built in `RemindersService.smsBody`)

> Glow Salon (via Morrri): Women's Cut with Mia is booked for Thu, Dec 17, 2:30 PM. Up to 3 msgs/appt. Msg&data rates may apply. HELP for help, STOP to opt out.

> Glow Salon (via Morrri): reminder, your Women's Cut with Mia is tomorrow (Thu 2:30 PM). Reply STOP to opt out.

> Glow Salon (via Morrri): reminder, your Balayage with Mia is in 2h (Thu 2:30 PM). Reply STOP to opt out.

## Why the messages say "(via Morrri)"

Morrri is a platform: it texts on behalf of many businesses, but the campaign is
registered to one brand. A reviewer comparing a sample message against the
registered brand has to find the brand in it, and `Glow Salon: reminder, …`
does not contain it. The two clean answers are to send under Morrri's brand
and name Morrri in the body, or to register every business as its own brand and
campaign — a brand, an EIN and a campaign per business. We took the first.

It costs 13 characters against a 160-character segment. Overflow into a second
segment was already possible with a long enough business, service and team
member name (the fixed text plus the longest lead and time is 88 characters,
leaving 72 for the three names together); this makes it likelier without
introducing it. If it starts costing real money, truncate in `smsBody` rather than dropping the brand.

The booking confirmation carries the frequency, rates, HELP and STOP as well, as the first message after opt-in should, so its fixed text is 134 characters: names over 26 characters together make it two segments. That is one text per booking, so it was accepted.

## Brand, not just campaign

The campaign sits under a brand, and a campaign cannot outrun a brand's
problems:

- Legal name, EIN and address must match the IRS CP-575 character for
  character. `lib/legal.ts` is what the website shows; it has to agree.
- An unvetted brand is throughput-capped whatever the campaign says.
- Verify the brand status is approved before resubmitting the campaign, or the
  campaign is reviewed against a brand that is not ready.

## Twilio console settings the reviewer tests

Reviewers text the number. Under the Messaging Service → Opt-Out Management
(Advanced Opt-Out), set each reply so it names the brand:

- **STOP:** `Morrri: you're unsubscribed from booking confirmations and reminders and won't get any more texts. Reply START to resubscribe.`
- **HELP:** `Morrri booking confirmations and reminders for businesses you book with. Up to 3 msgs per appointment. Msg & data rates may apply. Help: team@morrri.com. Reply STOP to opt out.`
- **START:** `Morrri: you're resubscribed to booking confirmations and reminders. Reply STOP to opt out.`

A HELP reply without the brand, a contact, the frequency, rates and STOP fails
on its own.

## Where it is registered

**Approved 2026-12-14**, use case Account Notification.

- Campaign: `CM83ae6f0890524a39f94ee1652eddf77c`
- Messaging Service: **Morrri Reminders**, `MG3407d37a5f316bdd39f5e453d49e0fd0`. This is
  `TWILIO_MESSAGING_SERVICE_SID`, and every send names it.
- Sender pool: `+19083897882` (local 10DLC number).
- `MG405104a7180f454292a4ea4d6273d197` is an older service with no campaign.
  Don't send through it, and don't move numbers back into it.

Approval routes nothing by itself: a number sends under the campaign only while
it sits in that Messaging Service's sender pool. Error 30034 on a new number
means its carrier registration has not finished; wait and retry.

## Before resubmitting

- [ ] `https://morrri.com/sms` returns 200 and shows the checkbox.
- [ ] The privacy policy's "Text messages" section and `/sms` carry the
      sentence quoted at the end of the Call-to-Action word for word, and the
      privacy policy's service-providers list excludes opt-in data.
- [ ] STOP, HELP and START replies are set as above.
- [ ] `https://morrri.com/terms` and `/privacy` return 200, and the home page
      describes the business and links to `/sms`.
- [ ] The consent wording is identical in all four places: the `SmsConsent`
      component, the privacy policy's "Text messages", terms section 6, and this
      file.
- [ ] The sample messages above match what `RemindersService.smsBody` builds,
      including "(via Morrri)".
- [ ] Brand status is approved, with legal name, EIN and address matching the
      CP-575.
- [ ] Optionally, a live business booking page a reviewer can walk end to end,
      cited in the Call-to-Action as a worked example.
