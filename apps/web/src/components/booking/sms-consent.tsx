import { Link } from "@/i18n/navigation";
import { cn } from "cn";

/**
 * The SMS opt-in, as one component, because the same markup has to appear in
 * two places: the last step of the booking flow, and /sms — the page carriers
 * are given as proof of the consent flow during A2P 10DLC review. Two copies
 * would eventually disagree, and a reviewer comparing them finds the mismatch.
 *
 * Always rendered, so the opt-in is plainly visible to anyone reading the page,
 * and only enabled once there is a number to send to. Never pre-ticked: consent
 * has to be given, not withdrawn. The wording carries the disclosures US
 * carriers expect, and must stay in step with what is filed with them and with
 * the "Text messages" section of the privacy policy.
 */
export function SmsConsent({
  checked,
  onChange,
  hasPhone,
}: {
  checked: boolean;
  onChange?: (next: boolean) => void;
  hasPhone: boolean;
}) {
  // lang="en": the wording is filed with the carrier and is English on every
  // locale until a translation is reviewed against that filing, so a Korean or
  // Chinese screen reader has to be told to read it as English (WCAG 3.1.2).
  return (
    <label lang="en" data-component="SmsConsent" className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-1"
        checked={checked}
        disabled={!hasPhone}
        readOnly={!onChange}
        onChange={onChange ? (e) => onChange(e.target.checked) : undefined}
      />
      <span className={cn(!hasPhone && "text-muted-foreground")}>
        Text me a booking confirmation and appointment reminders.
        <span className="block text-xs text-muted-foreground">
          {!hasPhone && "Add a mobile number above to turn this on. "}
          Morrri booking confirmations and reminders only, never marketing. Up to 3 messages per appointment.
          Message and data rates may apply. Reply STOP to unsubscribe, HELP for help. See our{" "}
          <Link href="/terms" target="_blank" className="underline">
            Terms
            <span className="sr-only"> (opens in a new tab)</span>
          </Link>{" "}
          and{" "}
          <Link href="/privacy" target="_blank" className="underline">
            Privacy Policy
            <span className="sr-only"> (opens in a new tab)</span>
          </Link>
          .
        </span>
      </span>
    </label>
  );
}
