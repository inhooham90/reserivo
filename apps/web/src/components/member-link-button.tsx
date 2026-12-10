"use client";

import { Tooltip } from "@base-ui/react/tooltip";
import { Check, Link2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { cn } from "cn";

/**
 * The booking page with one team member already chosen. The page falls back to
 * the whole team when the id is unknown, the person has left or offers nothing,
 * and its Back button always reaches everyone. The id is the membership id,
 * which the public page already carries, so the link reveals nothing new.
 * Always the bare (English) path: the client's language is not known here.
 */
export function memberBookingUrl(slug: string, memberId: string): string {
  return `${window.location.origin}/${slug}?with=${memberId}`;
}

/**
 * A small link icon beside a team member's name that copies their booking
 * link, for pasting into a text or email. Hover or focus says what it does;
 * after a click the same bubble says it worked, which is also what a phone
 * (no hover) sees.
 */
export function MemberLinkButton({
  slug,
  memberId,
  name,
  mine,
  className,
}: {
  slug: string;
  memberId: string;
  name: string;
  mine: boolean;
  className?: string;
}) {
  const t = useTranslations("memberLink");
  const [hovered, setHovered] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(id);
  }, [copied]);

  const label = mine ? t("copyMine") : t("copyFor", { name });

  return (
    <Tooltip.Root open={hovered || copied} onOpenChange={setHovered}>
      <Tooltip.Trigger
        delay={150}
        closeOnClick={false}
        data-component="MemberLinkButton"
        aria-label={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(memberBookingUrl(slug, memberId));
            setCopied(true);
          } catch {
            // No clipboard (insecure origin, denied permission): Settings → Team shows the same link.
          }
        }}
        className={cn(
          "grid size-8 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring",
          className,
        )}
      >
        {copied ? <Check aria-hidden className="size-4" /> : <Link2 aria-hidden className="size-4" />}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className="z-50">
          {/* Portaled outside the app's scope, so it carries the theme itself. */}
          <Tooltip.Popup className="theme-morrri max-w-64 rounded-full bg-foreground px-3 py-1.5 text-sm text-background shadow-md">
            {copied ? t("copied") : label}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
      <span aria-live="polite" className="sr-only">
        {copied ? t("copied") : ""}
      </span>
    </Tooltip.Root>
  );
}
