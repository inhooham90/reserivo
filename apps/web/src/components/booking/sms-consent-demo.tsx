"use client";

import { useState } from "react";
import { SmsConsent } from "@/components/booking/sms-consent";

/**
 * The /sms illustration of the opt-in. It ticks and unticks like the real one,
 * because a checkbox that looks usable but ignores the click misleads anyone
 * who tries it, a screen reader user most of all. Nothing is submitted: the
 * page has no form. A client component so the server-rendered page never
 * passes a handler (see SmsConsent).
 */
export function SmsConsentDemo() {
  const [checked, setChecked] = useState(false);
  return (
    <div data-component="SmsConsentDemo">
      <SmsConsent checked={checked} onChange={setChecked} hasPhone />
    </div>
  );
}
