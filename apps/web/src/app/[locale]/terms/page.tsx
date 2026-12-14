import type { Metadata } from "next";
import { Link } from "@/i18n/navigation";
import { LegalPage } from "@/components/legal/legal-page";
import { INTRO_MONTHS, INTRO_OFFER_ADVERTISED, INTRO_PRICE_CENTS, LEGACY_PLAN_PRICE_CENTS, PLANS } from "@reserivo/shared";
import { LEGAL } from "@/lib/legal";

const dollars = (cents: number) => "$" + (cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2));

export const metadata: Metadata = {
  title: `Terms of Service · ${LEGAL.product}`,
  description: `The terms on which ${LEGAL.product} is provided to businesses and their clients.`,
};

export default function TermsPage() {
  return (
    <LegalPage doc="terms" title="Terms of Service">
      <p>
        These terms cover your use of {LEGAL.product}, an online booking service for small businesses that take
        appointments, operated by {LEGAL.legalName}. By creating an account or booking an appointment through{" "}
        {LEGAL.product}, you agree to them.
      </p>

      <h2>1. What {LEGAL.product} is</h2>
      <p>
        {LEGAL.product} is software. It gives a business a public booking page, a calendar, a record of its clients,
        and a way to message them. We provide the software; we do not provide the services a business offers.
      </p>

      <h2>2. Bookings are between the client and the business</h2>
      <p>
        When you book an appointment, your agreement is with the business — the service, the price, the cancellation
        policy and the result are theirs. {LEGAL.legalName} is not a party to it. Questions about an appointment should
        go to the business.
      </p>
      <p>
        A price shown with a “+” is a starting price: the least the service costs. The final price can be higher,
        depending on what the service involves, and the business sets it. Ask the business if you want the final price
        confirmed before your appointment.
      </p>

      <h2>3. Your account</h2>
      <ul>
        <li>
          You must be at least 16 to hold an account or book an appointment yourself. A parent or guardian may book
          for someone younger
        </li>
        <li>Give accurate information and keep it up to date</li>
        <li>Keep your password to yourself; you are responsible for what happens under your account</li>
        <li>Tell us promptly if you think someone else has access</li>
      </ul>

      <h2>4. If you run a business on {LEGAL.product}</h2>
      <p>You are responsible for:</p>
      <ul>
        <li>The accuracy of your services, prices, hours and policies</li>
        <li>
          Telling a client the final price of a service you list at a starting price, before you provide it, and
          following the pricing and consumer laws that apply to you
        </li>
        <li>
          Having a lawful basis to hold your clients’ information, and answering their requests about it — the client
          records in your business are yours
        </li>
        <li>
          Contacting clients only as sections 6 and 7 allow — texts only where the client asked for them, email only
          to your own clients and never after they unsubscribe
        </li>
        <li>Your own obligations to your clients, including anything you promise them</li>
      </ul>

      <h2>5. Acceptable use</h2>
      <ul>
        <li>Do not use {LEGAL.product} unlawfully, or to harass anyone</li>
        <li>
          Do not send spam through the platform. A business may email its own clients under section 7; it may not email
          people it has no relationship with, buy or rent a list, or send to anyone who has unsubscribed
        </li>
        <li>Do not try to reach another business’s data, or interfere with the service or its security</li>
        <li>Do not scrape, resell or rebrand the service without our written agreement</li>
      </ul>

      {/*
        These are the SMS program terms a carrier looks for when it opens the
        Terms URL filed with the A2P 10DLC campaign — frequency, rates, STOP,
        HELP, carrier non-liability. They must agree with the consent checkbox
        and the privacy policy; see deploy/A2P-10DLC.md.
      */}
      <h2>6. Text messages</h2>
      <p>
        {LEGAL.product} sends booking confirmations and appointment reminders by text. The program is operated by {LEGAL.legalName} on behalf of
        the business you booked with, and messages identify both.
      </p>
      <p>
        <strong>Opting in.</strong> Texts are sent only to clients who gave a mobile number while booking and
        ticked the text message box on the booking page, which is never pre-ticked. Consent is not a condition of booking
        or of any service: your appointment is made whether or not you tick it.
      </p>
      <p>
        <strong>What is sent, and how often.</strong> Booking confirmations and appointment reminders only — never
        marketing, promotions or sales. Up to three messages per appointment you book. This is not a recurring
        subscription; messages stop when
        your appointments do.
      </p>
      <p>
        <strong>Cost.</strong> Message and data rates may apply. {LEGAL.product} does not charge for these messages, but
        your mobile carrier may charge you to receive them, according to your plan.
      </p>
      <p>
        <strong>Stopping them.</strong> Reply <strong>STOP</strong> to any message to end them immediately; we also
        clear the consent held on your record. Reply <strong>HELP</strong> for help, or email{" "}
        <a href={`mailto:${LEGAL.supportEmail}`} className="underline">
          {LEGAL.supportEmail}
        </a>
        . You can also untick the text message box the next time you book, or ask the business.
      </p>
      <p>
        <strong>Delivery.</strong> Carriers do not guarantee delivery, and neither do we. {LEGAL.legalName} is not
        liable for a reminder that arrives late or not at all, and a missed reminder does not change the terms of your
        appointment with the business.
      </p>
      <p>
        How your number is handled is set out in our{" "}
        <Link href="/privacy" className="underline">
          Privacy Policy
        </Link>
        ; the program is described in full at{" "}
        <Link href="/sms" className="underline">
          morrri.com/sms
        </Link>
        . We do not sell, rent or share mobile numbers, or the fact that you consented, with third parties for their
        own marketing.
      </p>
      <p>
        <strong>If you run a business:</strong> the <em>text messaging</em> features of {LEGAL.product} may not be used
        for marketing, and you may not add a client’s number on their behalf. We may suspend texting for an account
        that breaks this. Email is different and is covered by section 7.
      </p>

      <h2>7. Email to your clients</h2>
      <p>
        A business on {LEGAL.product} may email the clients it holds records for — an offer, a change of hours, news.
        Unlike text messages, this is email the client can stop at any time rather than something they had to ask for
        first.
      </p>
      <p>
        <strong>Who may be emailed.</strong> Only clients of your own business who gave an email address and have not
        unsubscribed. You may not import or buy a list, and you may not email someone who left.
      </p>
      <p>
        <strong>Unsubscribing.</strong> Every campaign carries an unsubscribe link and {LEGAL.legalName}’s postal
        address, added by us and not removable. We honour an unsubscribe immediately and centrally: once someone
        unsubscribes from your business, no campaign of yours can reach them again. It does not stop their booking
        confirmations or appointment reminders, which are not marketing.
      </p>
      <p>
        <strong>If you run a business:</strong> the content is yours and so is the responsibility for it — including
        having a lawful basis to contact your clients and honouring anything you promise them. There is a limit on how
        many clients one business may email in a day, because every business shares the same sending reputation. We may
        suspend email for an account that generates complaints, and we may refuse a campaign.
      </p>

      {/*
        Must match what checkout charges: the numbers come from the same
        constants as /pricing and the billing page (packages/shared billing.ts).
      */}
      <h2>8. Fees and subscriptions</h2>
      <p>
        Clients never pay {LEGAL.product}: booking through a business’s page is free, and anything a client pays for a
        service is between them and the business.
      </p>
      <p>
        <strong>Businesses.</strong> Taking bookings online needs a subscription, per business, plus any sales tax
        that applies. The plan depends on how many people take appointments at the business; managers and other staff
        who do not take appointments themselves are not counted, and every plan includes every feature:
      </p>
      <ul>
        <li>Solo, for 1 person taking appointments: {dollars(PLANS.SOLO.priceCents)} a month</li>
        <li>
          Team, for 2 to {PLANS.TEAM.maxBookable} people taking appointments: {dollars(PLANS.TEAM.priceCents)} a month
        </li>
        <li>
          Studio, for {(PLANS.TEAM.maxBookable ?? 0) + 1} or more: {dollars(PLANS.STUDIO.priceCents)} a month
        </li>
      </ul>
      <p>
        {INTRO_OFFER_ADVERTISED && (
          <>
            A business’s first subscription is {dollars(INTRO_PRICE_CENTS)} a month for its first {INTRO_MONTHS} months
            on the plan it starts on, and that plan’s price after that. A promotion code, where we offer one, replaces
            that introductory price rather than adding to it.{" "}
          </>
        )}
        Without a subscription the schedule, client records and your team’s own bookings keep working; only online
        booking is paused.
      </p>
      <p>
        <strong>Changing plan.</strong> When you subscribe, you get the smallest plan that covers your team. If adding
        someone who takes appointments would take you past your plan, we ask a manager to choose the larger plan
        first; we never move you to a more expensive plan without that choice. A manager can also move to a smaller
        plan that still covers the team. A change of plan takes effect at once, and the difference for the rest of the
        month is charged or credited on your next invoice.
      </p>
      <p>
        <strong>Earlier subscriptions.</strong> A business that subscribed to our earlier single plan at{" "}
        {dollars(LEGACY_PLAN_PRICE_CENTS)} a month stays on it until we move it to the plan for its team’s size, which
        we do only after emailing its managers at least 30 days beforehand.
      </p>
      <p>
        <strong>It renews automatically.</strong> The subscription is charged each month, in advance, to the payment
        method you gave, and continues until you cancel. When a discounted price is about to end, we email the
        business’s managers about a week beforehand with the date and the price that follows.
      </p>
      <p>
        <strong>Canceling.</strong> A manager can cancel at any time, online, from Settings, then Billing, then Manage
        billing. Canceling stops the next renewal; the subscription stays active until the end of the month already
        paid for, and online booking pauses after that. We do not refund a month that has already started, except
        where the law requires it.
      </p>
      <p>
        <strong>Payments</strong> are handled by Stripe; we never see or store your full card number. If a payment
        fails, Stripe retries it, and online booking pauses if it cannot be collected.
      </p>
      <p>
        <strong>Price changes.</strong> If we change the price of a subscription you already have, we will email the
        business’s managers at least 30 days before it takes effect, and you may cancel before then.
      </p>

      <h2>9. Availability and changes</h2>
      <p>
        We aim to keep {LEGAL.product} running and to give notice of planned downtime, but we do not guarantee
        uninterrupted service. We may add, change or withdraw features as the product develops.
      </p>

      <h2>10. No warranty</h2>
      <p>
        {LEGAL.product} is provided “as is”, without warranties of any kind so far as the law allows. We do not
        warrant that it will be free of errors or interruptions.
      </p>

      <h2>11. Limitation of liability</h2>
      <p>
        To the extent the law allows, {LEGAL.legalName} is not liable for indirect or consequential losses, lost
        profits, lost bookings, or loss of data. Nothing here excludes liability that cannot lawfully be excluded.
      </p>

      <h2>12. Ending it</h2>
      <p>
        You may stop using {LEGAL.product} at any time. We may suspend or close an account that breaches these terms,
        and will explain why where we can.
      </p>

      <h2>13. Changes to these terms</h2>
      <p>
        We will post any change here and update the date at the top. Significant changes will be sent to account
        holders directly.
      </p>

      <h2>14. Governing law</h2>
      <p>These terms are governed by the laws of {LEGAL.jurisdiction}.</p>
      {/*
        Sections 15 onward were added after 1–14, and appended rather than
        inserted so that "section 6" and "section 7" keep pointing at the SMS
        and email terms: the A2P 10DLC filing and section 4 both cite them.
      */}
      <h2>15. Your content, and ours</h2>
      <p>
        What you put into {LEGAL.product} stays yours: a business’s name, services, descriptions and notes, the messages
        you write, and the emails a business sends its clients. You allow us to store, display and deliver it only so far
        as we need to run the service for you, and you confirm you have the right to use it.
      </p>
      <p>
        The {LEGAL.product} name, the software and the design of the site belong to {LEGAL.legalName}. These terms
        let you use the service; they do not give you any other right in it.
      </p>
      <h2>16. Copyright complaints</h2>
      <p>
        If you believe something on {LEGAL.product} infringes your copyright, email{" "}
        <a href={`mailto:${LEGAL.supportEmail}?subject=Copyright`}>{LEGAL.supportEmail}</a> with:
      </p>
      <ul>
        <li>The work you believe is infringed</li>
        <li>Where the material is on {LEGAL.product}, such as the page’s address</li>
        <li>Your name, postal address, phone number and email</li>
        <li>A statement that you believe in good faith the use is not authorised by you, your agent or the law</li>
        <li>
          A statement, under penalty of perjury, that your notice is accurate and that you own the copyright or may
          act for its owner
        </li>
        <li>Your physical or electronic signature</li>
      </ul>
      <p>
        We will remove material we find infringing, and tell the person who posted it. We close the accounts of
        people who infringe repeatedly.
      </p>
      <h2>17. Open-source software</h2>
      <p>
        {LEGAL.product} is built with open-source software and typefaces. Their licences and copyright notices are
        listed in our <a href="/third-party-notices.txt">third-party notices</a>.
      </p>
      <h2>18. Accessibility</h2>
      <p>
        We aim to meet WCAG 2.2 Level AA. Our <Link href="/accessibility">accessibility statement</Link> explains what
        we have done, what we know still falls short, and how to get help if something does not work for you.
      </p>

      <h2>19. Mona, the AI assistant</h2>
      <p>
        Business accounts include Mona, an assistant built into {LEGAL.product}. Mona is software powered by artificial
        intelligence, not a person. She can look up a business’s schedule, clients, services and hours, and can
        prepare changes such as booking or moving an appointment or setting up services and hours.
      </p>
      <ul>
        <li>
          <strong>Nothing changes without you.</strong> Mona shows each change she proposes, and it is made only when
          the person using her confirms it. A confirmed change is that person’s action, with the same effect as making
          it in the app, and it is recorded against their account.
        </li>
        <li>
          <strong>She can be wrong.</strong> AI can misunderstand a request or state something incorrectly. Check what
          a confirmation shows before you confirm it, and check anything important in the app itself. Mona does not
          give legal, tax, medical or other professional advice.
        </li>
        <li>
          <strong>How she works.</strong> Your messages, and the business information needed to answer them, are
          processed by our AI provider as described in our <Link href="/privacy">Privacy Policy</Link>. Mona sees only
          what the person using her could already see in {LEGAL.product}.
        </li>
        <li>
          <strong>Fair use.</strong> Mona is for running your business on {LEGAL.product}. We limit how much each
          person and each business can use her, and we may change, limit or withdraw her.
        </li>
      </ul>

      <h2>20. Deposits</h2>
      <p>
        A business may ask its clients to pay a deposit, either when booking online or later through a link it sends.
        Deposits are optional for the business, and off unless it turns them on.
      </p>
      <ul>
        <li>
          <strong>The payment is between the client and the business.</strong> A deposit is paid to the business’s own
          Stripe account, under the business’s agreement with Stripe. {LEGAL.product} provides the software that asks for
          it and records the result; we are not a party to the payment and do not hold the money.
        </li>
        <li>
          <strong>The standard rule.</strong> A client who cancels before the business’s cancellation window gets the
          deposit back in full. If the client cancels inside that window or does not come, the business may keep it. If
          the business cancels, the deposit is refunded, unless the client asked it to cancel inside that window. The
          window and any further terms of the business are shown before a client pays.
        </li>
        <li>
          <strong>Refunds and disputes.</strong> Refunds go back to the card that paid, through Stripe, and banks usually
          take several business days to show them. A question or dispute about a deposit is for the client and the
          business to settle; card disputes follow Stripe’s and the card network’s rules.
        </li>
        <li>
          <strong>Fees.</strong> {LEGAL.product} charges no fee on deposits and keeps no part of them. Stripe charges
          the business its own processing fee on each payment, under the business’s agreement with Stripe, and does not
          return that fee when a deposit is refunded. If we ever introduce a fee of our own on deposits, we will email
          the business’s managers at least 30 days before it applies.
        </li>
        <li>
          <strong>Businesses’ responsibilities.</strong> A business that takes deposits is responsible for its own terms,
          its refunds, Stripe’s fees, and the taxes and laws that apply to what it charges.
        </li>
      </ul>

      <h2>Contact</h2>
      <p>
        {LEGAL.legalName}, {LEGAL.address}. Email{" "}
        <a href={`mailto:${LEGAL.supportEmail}`}>{LEGAL.supportEmail}</a>. See also our{" "}
        <Link href="/privacy">Privacy Policy</Link>.
      </p>
    </LegalPage>
  );
}
