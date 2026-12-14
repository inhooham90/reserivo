import { LEGAL } from "@/lib/legal";

type NavLabel = "schedule" | "customers" | "messages" | "myMessages" | "settings" | "myAppointments" | "admin";

/**
 * Which part of the signed-in app a path is, for the browser tab: "Customers ·
 * Morrri" instead of the same "Morrri" on every page (WCAG 2.4.2). These pages
 * are client components and cannot export metadata, so the (app) and (admin)
 * layouts set it from the path. `pathname` is without the locale prefix, as
 * `usePathname` from `@/i18n/navigation` gives it. Null leaves the title alone.
 */
export function pageLabel(pathname: string): NavLabel | null {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] === "admin") return "admin";
  if (parts[0] === "appointments") return "myAppointments";
  if (parts[0] === "messages") return "myMessages";
  if (parts[0] === "settings") return "settings";
  if (parts[0] === "s" && parts[1]) {
    const section = parts[2] ?? "calendar";
    if (section === "calendar") return "schedule";
    if (section === "customers") return "customers";
    if (section === "messages") return "messages";
    if (section === "settings") return "settings";
  }
  return null;
}

/** "(2) Customers · Morrri": the unread count first, so it shows in a narrow tab. */
export function pageTitle(label: string | null, unread = 0): string | null {
  if (!label) return null;
  const base = `${label} · ${LEGAL.product}`;
  return unread > 0 ? `(${unread}) ${base}` : base;
}
