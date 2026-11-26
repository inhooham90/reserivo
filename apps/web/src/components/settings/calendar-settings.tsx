"use client";

import { useTranslations } from "next-intl";
import { CalendarFeedPanel } from "@/components/calendar/calendar-feed";
import { SettingsSection } from "@/components/settings/settings-ui";
import { Link } from "@/i18n/navigation";
import { useSalon } from "@/lib/salon-context";
import { textLink } from "@/lib/v3";

/**
 * Subscribe links for this business's schedule. Which ones appear follows the
 * person's own roles here, as the API does: whoever takes appointments gets
 * theirs, a manager gets the whole business. Read off `me`, not `isManager`,
 * because a site admin with no membership is a manager to the UI but gets no
 * feed from the API: a standing read link is not an admin tool.
 */
export default function CalendarSettings() {
  const { salon, me } = useSalon();
  const t = useTranslations("calendar.settings");
  const takes = me?.roles.includes("DESIGNER") ?? false;
  const manages = me?.roles.includes("MANAGER") ?? false;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <p className="max-w-[62ch] text-sm text-body">{t("intro")}</p>
      {!takes && !manages && <p className="text-sm text-body">{t("noMembership")}</p>}
      {takes && (
        <SettingsSection title={t("mineTitle")} hint={t("mineHint")}>
          <CalendarFeedPanel kind="MINE" salonId={salon.id} />
        </SettingsSection>
      )}
      {manages && (
        <SettingsSection title={t("businessTitle")} hint={t("businessHint")}>
          <CalendarFeedPanel kind="BUSINESS" salonId={salon.id} />
        </SettingsSection>
      )}
      <p className="text-sm text-body">
        {t.rich("personal", {
          link: (chunks) => (
            <Link href="/appointments" className={textLink}>
              {chunks}
            </Link>
          ),
        })}
      </p>
    </div>
  );
}
