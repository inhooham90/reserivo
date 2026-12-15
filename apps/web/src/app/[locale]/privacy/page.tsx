import type { Metadata } from "next";
import { LegalPage } from "@/components/legal/legal-page";
import { ASSISTANT_RETENTION_DAYS, REVIEW_REQUEST_GAP_DAYS, REVIEW_REQUEST_MAX_ATTEMPTS } from "@reserivo/shared";
import { LEGAL } from "@/lib/legal";

export const metadata: Metadata = {
  title: `Privacy Policy · ${LEGAL.product}`,
  description: `How ${LEGAL.product} collects, uses and protects personal information.`,
};

export default function PrivacyPage() {
  return (
    <LegalPage doc="privacy" title="Privacy Policy">
      <p>
        {LEGAL.product} is an online booking service for small businesses that take appointments, operated by{" "}
        {LEGAL.legalName}. This policy explains what personal information we handle, why, and what you can do about it.
      </p>

      <h2>Two kinds of people use {LEGAL.product}</h2>
      <p>
        <strong>Business staff</strong> hold an account with us — managers and team members who run a business on the
        platform.
      </p>
      <p>
        <strong>Business clients</strong> book appointments through a business’s booking page. If you are a client, the
        business you booked with decides how your information is used; we hold and process it on their behalf and act on
        their instructions. A client can book without an account, or create one to see their appointments, message the
        business and rate a visit.
      </p>

      <h2>What we collect</h2>
      <h3>From business staff</h3>
      <ul>
        <li>Name, email address and a password, which is stored only as a cryptographic hash — we never see it</li>
        <li>An optional phone number</li>
        <li>Which businesses you work in and your role in each</li>
        <li>IP address and browser details when you sign in or change something, kept as a security and audit record</li>
        <li>
          If you manage a business’s subscription: billing details. Card details are entered on Stripe’s pages and go
          to Stripe; we keep only a customer reference, the subscription’s status and its dates, never a card number
        </li>
        <li>
          If a business takes deposits: the identifier of the Stripe account it connected, and whether that account can
          take payments. The account itself is held by Stripe under the business’s own agreement with Stripe
        </li>
        <li>
          If you ask to open a business on {LEGAL.product}: its name, address and phone number. A business’s name,
          and the address and phone number it chooses to add, are shown publicly on its booking page
        </li>
        <li>What you type to Mona, our AI assistant, and her replies — see “Mona, the AI assistant” below</li>
        <li>
          How you use {LEGAL.product}: pages visited, which buttons are pressed (never what they say), errors, and
          recordings of your screen in the signed-in app with every piece of text and everything you type hidden — see
          “Usage analytics and error reports” below
        </li>
      </ul>
      <h3>From business clients</h3>
      <ul>
        <li>Name, email address and phone number, given when booking, so the business can reach you about it</li>
        <li>
          If you create an account: a password, stored only as a cryptographic hash, and whether you have confirmed
          your email address
        </li>
        <li>
          Your appointments — times, services and prices, and what the business notes during and after a visit: the
          final price and, when it changed, a short note saying why; any discount; how you paid; any tip, how it was
          paid and how it was shared; whether it was your first visit; and any refund, with the reason
        </li>
        <li>
          IP address and browser details when you book, confirm or cancel, kept as a security and audit record
        </li>
        <li>
          When you book online, a security check run by Cloudflare looks at your browser and connection to tell people
          from automated bots. Cloudflare tells us only whether the check passed, and does not use what it sees for
          advertising or to track you across websites
        </li>
        <li>
          If a business asks for a deposit: its amount, and whether it was paid, refunded or kept. You pay on Stripe’s
          page, to the business’s own Stripe account; we keep Stripe’s references to the payment, never your card
          details
        </li>
        <li>
          Notes you add when booking, notes and labels the business keeps about you, and whether the business has
          stopped taking online bookings from you
        </li>
        <li>Messages exchanged with the business through {LEGAL.product}</li>
        <li>
          Ratings you give a team member after a visit: four scores, for the quality of the work, friendliness, value
          for the price, and punctuality. Others only ever see averages across several clients, never with your name,
          and you can change yours at any time
        </li>
        <li>Whether you agreed to text reminders, and when</li>
        <li>
          Whether you unsubscribed from a business’s emails, from every business’s promotions, or from all our email,
          and when
        </li>
        <li>
          Which pages you view and any errors you run into, without your name, email or phone number — see “Usage
          analytics and error reports” below. Booking pages are never recorded
        </li>
      </ul>

      <h2>Text messages</h2>
      <h3>How you opt in</h3>
      <p>
        Text reminders are optional and off unless you ask for them. When you book on a business’s booking page, the
        last step asks for your name, email and phone number. Giving the number does not sign you up for texts: for
        those you may tick a separate box that is never pre-ticked, reading:
      </p>
      <p>
        “Text me a reminder before my appointment. {LEGAL.product} appointment reminders only, never marketing. 1–2
        messages per appointment. Message and data rates may apply. Reply STOP to unsubscribe, HELP for help. See our
        Terms and Privacy Policy.”
      </p>
      <p>
        You can finish booking without ticking the box, and nothing about the appointment changes
        either way. Consent is recorded against your record at that business, with the date and time.
      </p>

      <h3>What we send</h3>
      <p>
        Appointment reminders only — typically one the day before and one a couple of hours ahead, depending on what
        the business has chosen. One to two messages per appointment. We never send marketing by text.
      </p>

      <h3>How you stop them</h3>
      <p>
        Reply <strong>STOP</strong> to any message and they end immediately; reply <strong>HELP</strong> for help. You
        can also untick the reminder box next time you book, or ask the business. When you reply STOP we clear the
        consent on your record as well, so nothing is queued against it.
      </p>

      <h3>Who sees your number</h3>
      <p>
        <strong>
          No mobile information will be shared with third parties or affiliates for marketing or promotional purposes. Text messaging opt-in data and consent are excluded from every kind of sharing this policy describes, and will not be shared with any third party.
        </strong>{" "}
        We do not sell or rent mobile numbers. Your number is passed to our messaging provider for the sole purpose of
        delivering the reminders you asked for, and it may not use it for anything else. Within a business, contact details are visible to its managers only.
      </p>

      <h2>Email from the business</h2>
      <p>
        Separately from booking confirmations and reminders, the business you booked with may email you about the
        business — an offer, a change of opening hours, news. Only businesses you have a record with can do this;
        nobody buys or rents a list, and {LEGAL.product} never emails you on its own behalf about anything other than your account.
      </p>
      <p>
        <strong>Asking for a rating.</strong> If the business has it turned on, about two hours after a completed visit
        we email you once asking you to rate the person who did it. If you don’t, we may ask again after a later visit
        with them, but never within {REVIEW_REQUEST_GAP_DAYS} days of the last time and at most{" "}
        {REVIEW_REQUEST_MAX_ATTEMPTS} times in all; once you rate them, we stop. The link in that email lets you rate
        without an account, and change your rating later.
      </p>
      <p>
        <strong>How you stop it.</strong> Every one of those emails carries an unsubscribe link at the bottom, along
        with our postal address. One click stops that business’s emails, immediately and for good, and you never need an
        account or a password to do it. The page the link opens lets you go further if you want to:
      </p>
      <ul>
        <li>
          <strong>Promotions from every business on {LEGAL.product}</strong>, including businesses you book with later. We
          keep that choice against your email address, so it applies wherever you book.
        </li>
        <li>
          <strong>Every email from {LEGAL.product}</strong>, including confirmations, changes and reminders for
          appointments you book. Sign-in and password-reset emails you ask for are still sent, because without them
          you could not get back into your account.
        </li>
      </ul>
      <p>
        Unsubscribing from one business, or from every business’s promotions, also stops requests for a rating. It
        does <strong>not</strong> stop
        confirmations, changes or reminders for appointments you book. Those are part of the booking, not marketing, and you would
        not want to lose them. Text reminders are separate: reply STOP to any of them.
      </p>
      <p>
        <strong>We do not sell, rent or share email addresses with third parties for their own marketing.</strong> Your
        address goes to our email provider for the sole purpose of delivering the message.
      </p>

      <h2>Cookies and browser storage</h2>
      <p>
        We use what the service needs to work, plus one analytics tool of our own. There are no advertising cookies
        and nothing that follows you to other websites.
      </p>
      <ul>
        <li>
          <strong>Sign-in cookie.</strong> Keeps you signed in. It can only be read by our servers, and it expires,
          or is removed when you sign out.
        </li>
        <li>
          <strong>Language cookie.</strong> Remembers the language you chose, so the next page is in it too.
        </li>
        <li>
          <strong>Your last business.</strong> For business staff, your browser remembers which business you last
          opened, so signing in takes you back to its schedule. It stays on your device and is never sent to us.
        </li>
        <li>
          <strong>Usage analytics.</strong> A random identifier kept in your browser’s storage (not a cookie), so
          our analytics can tell one visit from the next. See “Usage analytics and error reports” below.
        </li>
      </ul>
      <p>
        Nothing here is used for advertising. Blocking the sign-in and language cookies will stop sign-in and the
        language choice from working; blocking analytics changes nothing about how the service works.
      </p>
      <p>
        <strong>Do Not Track.</strong> Some browsers can send a “Do Not Track” or Global Privacy Control signal. If
        yours sends either one, we do not load our analytics at all, and the service otherwise works the same way. We
        do not track you across websites, and we do not sell or share personal information.
      </p>

      <h2>Usage analytics and error reports</h2>
      <p>
        To find and fix problems and to learn which parts of {LEGAL.product} are used, we use PostHog, an analytics
        service. It records which pages are viewed, which buttons are pressed and errors that happen, along with the
        browser, device type and approximate location (country and city) that come with any web request. Your IP
        address is used to work out that location and is then discarded.
      </p>
      <ul>
        <li>
          <strong>Never what is on the screen.</strong> The text of what you click is not recorded, and neither is
          anything you type. Links from our emails have their private codes removed before anything is sent.
        </li>
        <li>
          <strong>Counted, not named.</strong> Visitors who are not signed in, including everyone booking as a guest,
          are counted without being identified. If you are signed in, PostHog knows you by an account number, never
          by your name, email or phone.
        </li>
        <li>
          <strong>Screen recordings, business staff only.</strong> On a business’s own pages in the signed-in app (its
          schedule, clients, messages and settings), we record how the page is used so we can see where something
          gets in the way. Every piece of text and everything typed is hidden in the recording, so it shows layout
          and clicks, not anyone’s information. Booking pages, a client’s own appointments and messages, sign-in
          pages and links from our emails are never recorded.
        </li>
        <li>
          <strong>Error reports</strong> carry what went wrong and where, with email addresses and phone numbers
          removed from the message.
        </li>
      </ul>
      <p>
        PostHog processes this for us, in the United States, and may not use it for anything else. A browser that
        sends Do Not Track or Global Privacy Control, or that blocks the script, sends nothing.
      </p>

      <h2>Mona, the AI assistant</h2>
      <p>
        Business staff can ask Mona, an assistant built into {LEGAL.product}, to look things up and to prepare changes
        to their business. Mona is powered by artificial intelligence provided by Anthropic.
      </p>
      <ul>
        <li>
          <strong>What is processed.</strong> The messages a staff member types, and the business information needed
          to answer them: the schedule, services, hours, team, and client records. A client’s email address and phone
          number are included only when the staff member asking is a manager, who can already see them.
        </li>
        <li>
          <strong>Who processes it.</strong> That information is sent to Anthropic to generate the reply. Anthropic
          acts as our service provider: under its terms for business customers it may use the information only to
          provide the service to us, not to train its models, and it may keep it for a limited period for safety and
          abuse monitoring.
        </li>
        <li>
          <strong>How long we keep it.</strong> A conversation is private to the staff member who had it. It is deleted
          when they start a new chat, and otherwise {ASSISTANT_RETENTION_DAYS} days after its last message.
        </li>
        <li>
          <strong>No automated decisions.</strong> Mona changes nothing by herself. Every change she prepares is shown
          to the staff member and made only when they confirm it.
        </li>
      </ul>
      <p>Clients of a business do not talk to Mona, and she never contacts them.</p>

      <h2>Calendar subscriptions</h2>
      <p>
        You can subscribe to your appointments from a calendar app such as Google Calendar, Apple Calendar or Outlook,
        using a private link you create in {LEGAL.product}. When you add that link to a calendar app, its provider
        fetches your appointments from us and holds a copy under its own privacy policy. For business staff the
        entries carry a client’s name and the service only, never contact details, notes or prices. You can turn a
        link off at any time, and resetting your password turns off all of them.
      </p>

      <h2>Why we use it</h2>
      <ul>
        <li>To take and manage bookings, and to show businesses their schedule</li>
        <li>To send booking confirmations, changes and reminders</li>
        <li>
          To let the business you booked with email you about the business itself, until you unsubscribe — see “Email
          from the business” above
        </li>
        <li>To let clients and businesses message each other without exchanging personal contact details</li>
        <li>To keep accounts secure and investigate misuse</li>
        <li>To find and fix errors, and to learn which parts of the service are used, so we can improve it</li>
        <li>To meet our legal and accounting obligations</li>
      </ul>

      <h2>Contact details stay inside the business</h2>
      <p>
        {LEGAL.product} is built so a client’s email address and phone number are visible only to that business’s
        managers. Other team members see only the clients who have booked with them, and of those only a name and the
        business’s own notes; they message clients through the platform rather than directly. This is a deliberate design choice, not only a policy.
      </p>

      <h2>Who else sees it</h2>
      <p>Service providers who help us run {LEGAL.product}:</p>
      <ul>
        {LEGAL.processors.map((p) => (
          <li key={p.name}>
            {p.name} — {p.purpose}
          </li>
        ))}
        <li>Our hosting and database provider, which stores the service’s data</li>
      </ul>
      <p>
        They may only use it to provide that service to us. <strong>We do not sell personal information.</strong> None of
        this sharing includes text messaging opt-in data or consent, which is never shared with any third party (see
        “Text messages” above). We
        may also disclose information if the law requires it, or to protect the rights and safety of people using the
        service.
      </p>

      <h2>How long we keep it</h2>
      <p>
        Account and booking records are kept while the business uses {LEGAL.product}, and afterwards only for as long as
        we need them for legal, tax or accounting reasons. Security and audit records are kept so we can investigate
        problems after the fact. Conversations with Mona are kept for at most {ASSISTANT_RETENTION_DAYS} days, as
        described above.
      </p>

      <h2>Your choices</h2>
      <ul>
        <li>Ask for a copy of the information we hold about you, or ask us to correct or delete it</li>
        <li>Withdraw consent to text reminders at any time</li>
        <li>
          Unsubscribe from one business’s emails, from every business’s promotions, or from all our email, at any time,
          using the link in any of them
        </li>
        <li>
          Not be treated differently for using any of these rights
        </li>
        <li>
          If you are a client of a business, you can also ask the business directly — it is their record, and we will
          help them act on your request
        </li>
      </ul>
      <p>
        Email <a href={`mailto:${LEGAL.supportEmail}`}>{LEGAL.supportEmail}</a> and we will respond as quickly as we
        can. We may need to confirm it is you before acting on a request, and you may ask someone to make a request
        for you.
      </p>
      <p>
        Some U.S. states, such as California, give their residents these rights by law. We do not sell personal
        information or share it for targeted advertising, so there is no sale or sharing to opt out of. We do not use
        personal information to make decisions about you that have legal or similarly significant effects.
      </p>

      <h2>Security</h2>
      <p>
        Passwords are hashed with Argon2 and never stored in a readable form. Traffic is encrypted in transit. Access
        to client contact details is limited to a business’s managers, and changes are recorded in an audit log.
      </p>

      <h2>Children</h2>
      <p>
        {LEGAL.product} is not intended for children under 16, and we do not knowingly collect their information. A
        parent or guardian may book on a child’s behalf.
      </p>

      <h2>Changes</h2>
      <p>
        If this policy changes we will update the date at the top, and tell account holders directly when the change
        is significant.
      </p>

      <h2>Contact</h2>
      <p>
        {LEGAL.legalName}, {LEGAL.address}. Email{" "}
        <a href={`mailto:${LEGAL.supportEmail}`}>{LEGAL.supportEmail}</a>.
      </p>
    </LegalPage>
  );
}
