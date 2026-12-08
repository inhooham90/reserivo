import { Wordmark } from "@/components/brand/wordmark";
import { Link } from "@/i18n/navigation";

/**
 * The page around a card that an emailed link opens (confirm a booking, pay a
 * deposit). The Morrri theme has to cover the whole page: put on the narrow
 * <main> alone, it painted a white strip down an off-white page.
 */
export function LinkPageFrame({ children }: { children: React.ReactNode }) {
  return (
    <div data-component="LinkPageFrame" className="theme-morrri flex flex-1 flex-col bg-lavender">
      <header className="mx-auto flex w-full max-w-[calc(1200px+5rem)] px-6 pt-8 pb-6 md:px-10">
        {/* The wordmark is artwork, never set in type. */}
        <Link href="/" className="shrink-0 rounded-sm leading-none outline-none focus-visible:ring-3 focus-visible:ring-ring">
          <Wordmark className="w-[74px]" />
        </Link>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center px-6 pb-16 outline-none md:pb-24">
        {children}
      </main>
    </div>
  );
}
