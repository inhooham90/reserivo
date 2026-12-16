# CODEMAP: where things are, what's next, what to watch

A working map for Claude sessions, so a task starts from the right file instead of a search. **CLAUDE.md holds the rules and the reasons; this file holds locations, plans and open risks.** Don't copy rules here: link to the CLAUDE.md section instead.

Last updated 2026-11-25. Check a path before relying on it; update this file in the same change as a move, a new module, or a finished plan.

---

## 1. Layout

```
apps/api            NestJS 11, ESM (.js import suffixes), Prisma 7 + pg adapter
  prisma/           schema.prisma, migrations/ (hand-written when destructive)
  src/<module>/     one folder per domain, see §2
  src/generated/    Prisma client (regenerate, never edit)
  test/             e2e specs, *.e2e-spec.ts; helper business.ts (approveBusiness)
apps/web            Next.js (read apps/web/AGENTS.md: APIs differ from training data)
  messages/         en, ko, zh, es .json: must stay key-for-key identical
  src/app/[locale]/ routes, see §4
  src/components/   see §5
  src/lib/          see §5
packages/shared/src zod schemas + pure helpers used by both apps, see §3
deploy/             HEROKU.md (runbook), A2P-10DLC.md, heroku-deploy.ps1/.sh
scripts/third-party-notices/   generates apps/web/public/third-party-notices.txt
DESIGN.md           Morrri v3 visual spec    compose.yaml / compose.prod.yaml
```

Biggest files (read with offset/limit or grep first):
`web …/s/[salonId]/calendar/page.tsx` 1274 · `components/booking/booking-flow.tsx` 882 · `api appointments/appointments.service.ts` 587 · `components/settings/service-setup.tsx` 539 · `web [locale]/page.tsx` (home) 417 · `messaging.service.ts` 397 · `campaigns.service.ts` 389.

## 2. API modules (`apps/api/src`)

| Module | Owns | Start at |
|---|---|---|
| `auth` | register/login/refresh, verify email, reset, JWT, business flags | `auth.service.ts`, `business-account.ts`, `user-tokens.service.ts` |
| `tenancy` | `:salonId` guard, `@SalonRoles`, `@Tenant`, isManager | `salon-membership.guard.ts`, `access.ts` |
| `salons` | create/update business, public `/salons/by-slug` | `salons.service.ts` (`toSalon`) |
| `members` | team, roles, `findDesigner`, hours seeding on role change | `members.service.ts` |
| `invitations` | invite links (hash-only), emailed to the invitee | |
| `services` | business menu (`/menu`, managers change it) and each team member's offerings of it; bulk create; item fields copied onto every offering | `services.service.ts` (`changeItem`), `services.controller.ts` (`MenuController` too) |
| `salon-hours` | business opening hours, `seedDefaults/seedMemberHours` | |
| `availability` | personal hours/exceptions; **pure slot engine** | `slot-engine.ts`, `slots.service.ts` |
| `appointments` | public + staff booking, "anyone", cancel, reschedule, `ownedBy()`, email confirmation + release sweep | `appointments.service.ts`, `booking-guard.service.ts` (all online-booking checks), `pending-bookings.scheduler.ts`, `time-blocks.service.ts` (blocked-out time) |
| `booking-invites` | personal (emailed) and share-link booking invitations | `booking-invites.service.ts` |
| `customers` | CRM, contact visibility, block/unblock | `customers.service.ts` |
| `messaging` | relay threads, SSE live events, 5-min email nudges | `messaging.service.ts`, `live-events.service.ts` |
| `notifications` | email transport (Resend/Log), SMS (Twilio), templates | `templates.ts`, `notifications.types.ts` |
| `reminders` | cron sweep for reminders | `reminders.service.ts` |
| `campaigns` | marketing email, unsubscribe scopes | `campaigns.service.ts`, `campaign-template.ts` |
| `ratings` | designer ratings in four parts (`me/ratings`), staff breakdown (`salons/:id/ratings`), emailed review link (`public/reviews/:token`), review-request sweep (`review-requests.service.ts`, every 10 min) | |
| `assistant` | Mona: read tools and confirm-first change actions over the services above, streaming chat and confirm (SSE over POST), conversations with a pending proposal, monthly cap and daily limit | `assistant.service.ts` (loop, pause/confirm, metering), `assistant.tools.ts` (reads), `assistant.actions.ts` (prepare/execute changes), `assistant.prompt.ts` |
| `deposits` | Settings → Payments: Connect onboarding, the deposits switch, the business's terms; `isActive`, settle, refund | `deposits.service.ts`, `payments.controller.ts`; client/staff/webhook routes in `appointments/deposits.controller.ts` |
| `billing` | Stripe over fetch, webhook, checkout/portal; Free/Trial admin override | `billing.service.ts`, `billing-state.ts` (who may take online bookings), `stripe-signature.ts` |
| `setup` | setup-guide progress | `setup.service.ts`, `mark-setup-step.ts` |
| `calendar` | iCal subscribe feeds (`/calendar/{token}.ics`) | `calendar-feeds.service.ts` |
| `business-requests` | "become a business" requests + admin review | `business-requests.service.ts` |
| `admin` | site-admin console API, impersonation, bootstrap, Free/Trial per business | `admin.service.ts`, `site-admin.guard.ts` |
| `audit` | interceptor logging every mutation | `audit.interceptor.ts` |
| `config` | env schema (empty string = absent) | `env.ts` |
| `observability` | PostHog over fetch: `track()` product events (signed_up, email_verified, business_created, appointment_booked, subscription_status_changed), `reportError()`; unhandled 500s via `ReportingExceptionFilter`, every ERROR log line (cron sweeps) via `ReportingLogger` | `posthog.ts`, `reporting.ts` |
| `common` | `@Public`, `@OptionalAuth`, `@CurrentUser`, `ZodValidationPipe` | |

## 3. Shared (`packages/shared/src`)

`salon.ts` (salon schemas, `RESERVED_SLUGS`, phone schema, `telHref`/`mapsHref`) · `address.ts` (`US_STATES`, `businessAddressSchema`, `formatAddress`, `ADDRESS_COLUMNS`) · `appointment.ts` (statuses, time gates) · `availability.ts` · `time.ts` (only place for tz conversion) · `calendar.ts` (`buildIcs`, Google URLs) · `business-request.ts` · `billing.ts` (price copy) · `setup.ts` · `rating.ts` (four dimensions, `masterStars`, `REVIEW_REQUEST_*`) · `campaign.ts` · `message.ts` · `customer.ts` · `member.ts` · `roles.ts` · `invitation.ts` · `auth.ts` · `admin.ts` · `legal.ts` (`SMS_PROGRAM_ENABLED`, company details) · `locale.ts` · `assistant.ts` (Mona chat input, status, stream events) · `deposit.ts` (deposit types, `depositCentsFor`, payments status, pay page) · `observability.ts` (`scrubPersonal`). New file → add to `index.ts`. After editing: `npm run -w @reserivo/shared build`, then restart the `api` container.

## 4. Web routes (`apps/web/src/app/[locale]`)

- Public: `page.tsx` (home), `[slug]` (booking page), `pricing`, `terms`, `privacy`, `accessibility`, `sms`, `invite/[token]`, `u/[token]` (unsubscribe)
- `(auth)`: login, register, forgot-password, reset-password, verify-email
- `(app)`: `dashboard` (redirector only), `appointments` (client's bookings + personal calendar feed), `messages[/id]`, `settings` (account: your businesses, create, **business request**)
- Public also: `confirm/[token]` (guest booking confirmation, button press). `[slug]` (its address is changed only by a site admin, on the admin business page; the old one is released, not forwarded) reads `?invite=` and shows an invitation-only notice without one, `?with={membershipId}` to open on one team member's services (copied from the link icon beside each name in the schedule's column headers, `components/member-link-button.tsx`, or "Copy link" in Settings → Team; unknown ids fall back to the whole team), and `?deposit=`/`?deposit_cancelled=` on return from Stripe. `pay/[token]`: the deposit request link staff send. `review/[token]`: the emailed rating link (reads on load, saves on a button press; `components/rating/rating-form.tsx` is the four-row form shared with My appointments).
- `(app)/s/[salonId]`: `calendar` (the schedule), `customers[/campaigns]` (block/unblock on a record), `messages`, `settings/{,team,services,hours,booking,calendar,billing,payments}`, each mirrored under `@modal/(.)settings/*` as one-line re-exports of `components/settings/*`
- `(admin)/admin`: overview, `requests` (business requests), `audit`, `users/[userId]`, `salons/[salonId]`

## 5. Web components and lib

- `components/settings/`: one file per settings section + `settings-dialog.tsx` (rail: `SECTIONS`, `MANAGER_ONLY`) + `settings-ui.tsx` (`SettingsSection/Rows/Row`)
- `components/booking/booking-flow.tsx`: whole public booking flow (invitation check, `Confirmation` incl. the PENDING "check your email" state) · `turnstile.tsx` (bot check widget)
- `components/settings/booking-settings.tsx`: Online booking (mode, cap, share links, personal invites)
- `components/calendar/`: `add-to-calendar.tsx`, `calendar-feed.tsx` (`CalendarFeedPanel`)
- `components/salon/`: `create-salon-card.tsx` (prefill from request), `business-request-card.tsx`
- `components/address-fields.tsx` (4-part address, controlled) · `business-contact.tsx` · `field-error.tsx` · `setup/` · `staff/new-appointment-form.tsx` · `staff/appointment-money.tsx` (price and discount, complete step, tip and split, recorded refund: the money half of the schedule's `AppointmentPanel`)
- `components/assistant/mona-chat.tsx`: Mona launcher and panel, mounted in the salon layout; `proposal-card.tsx` renders a proposed change with Confirm/Cancel; `lib/assistant.ts` reads her stream
- `lib/api.ts` (fetch wrapper, `ApiError`) · `auth.tsx` · `format.ts` + `use-format.ts` (all Intl) · `live.ts` (SSE) · `salon-context.tsx` (`useSalon`, `salonKeys`) · `v3.ts` (pill classes) · `legal.ts` · `admin-queries.ts` · `service-templates.ts`
- `lib/analytics.ts` (PostHog loader, `before_send` URL cleaning) · `components/analytics.tsx` (identify, replay on/off per page; mounted in `providers.tsx`) · `src/instrumentation.ts` (Next server render errors)
- `i18n/navigation.ts`: the only source of `Link`/`useRouter`/`usePathname`/`redirect`

## 6. Recipes

- **New API feature**: module folder (`*.module.ts`, `*.controller.ts`, `*.service.ts`) → register in `app.module.ts` → zod schema in shared → e2e spec in `apps/api/test` (call `approveBusiness` before `POST /salons`).
- **New business settings section**: component in `components/settings/` → two one-line `page.tsx` re-exports (`settings/<x>` and `@modal/(.)settings/<x>`) → add to `SECTIONS` → `settings.sections.<x>.{label,hint}` in all four languages.
- **Copy in four languages**: write a Node script that edits all of `messages/*.json` at once (preserve indent and EOL), then check key parity (§7). Past scripts lived in the session scratchpad; they're throwaway.
- **Schema change**: edit `schema.prisma` → new folder `migrations/<timestamp>_<name>/migration.sql` written by hand → `npm run -w api prisma:generate` → apply (§7) → `migrate diff … --exit-code`. **Never edit a migration once the container has booted**: see §8.
- **New email**: add to the `NotificationEvent` union (`notifications.types.ts`) → `case` in `templates.ts` → `notifications.emit(...)`.
- **New root page**: add its path to `RESERVED_SLUGS`.

## 7. Commands that work on this machine

```powershell
# API: types, unit, e2e (run from S:\ uppercase, see CLAUDE.md Gotchas)
Set-Location S:\ReservationsApp\apps\api; npx tsc --noEmit -p tsconfig.json
npx vitest run                                        # unit, ~4 s
npx vitest run --config ./vitest.config.e2e.ts        # e2e, needs Docker, ~20 s
npm run lint                                          # oxlint
# Web: types and lint (ignore errors under .next/: stale generated route types)
Set-Location S:\ReservationsApp\apps\web; npx tsc --noEmit -p tsconfig.json; npm run lint
# Shared
Set-Location S:\ReservationsApp; npm run -w @reserivo/shared build
```
```bash
docker compose exec -T api npx prisma migrate deploy
docker compose exec -T api npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
docker compose logs api --tail 80
# message key parity (from apps/web)
node -e "const f=o=>Object.entries(o).flatMap(([k,v])=>typeof v==='object'?f(v).map(x=>k+'.'+x):[k]);const en=new Set(f(require('./messages/en.json')));for(const l of ['ko','zh','es']){const s=new Set(f(require('./messages/'+l+'.json')));console.log(l,[...en].filter(k=>!s.has(k)).concat([...s].filter(k=>!en.has(k))))}"
```

## 8. Tooling traps (cost real time before)

- `python` is the Windows Store stub: it prints "Python" and does nothing. Use Node for scripts.
- Many source files are **CRLF**. Exact multi-line matches in Node/sed scripts fail silently; use the Edit tool, or single-line sed.
- **Never round-trip a source file through PowerShell 5.1's `Get-Content`/`Set-Content`.** `Get-Content -Raw` reads UTF-8 as Windows-1252 and `Set-Content -Encoding utf8` adds a BOM, so every em dash becomes `â€”`. Recovery without git: strip the 3-byte BOM and `iconv -f utf-8 -t cp1252` in Git Bash.
- `npx prisma format` realigns the whole schema (80-line diff). Don't run it; `prisma validate` is enough.
- **Migrations apply whenever the `api` container boots.** If Docker has been up since a migration was written, treat it as applied and add a new one. Editing an applied migration caused the 2026-11-25 500 ("column does not exist").
- Prisma `select` objects held in constants skip TypeScript's excess-property check, so a removed column can compile and fail at runtime. Grep for the column name after a rename.
- Next page files must export only the page: shared helpers go in `lib/`.
- **Sweeps are global.** Calling `releaseUnconfirmed()` or a reminder sweep with a future `now` in an e2e spec cancels other specs' rows mid-run (random failures in unrelated files, 2026-11-26). Backdate your own row instead.
- An intermittent e2e failure: rerun the full suite 3–4 times and capture the error to a file before concluding anything.

## 9. Open plans (not built)

| Plan | Status / notes |
|---|---|
| **Mona assistant** (chat bubble, Claude tool use) | **Phase 1 (read-only Q&A) built 2026-11-29**; **live in production since 2026-11-30** (commit c3033df, API v25, web v19; workspace-scoped key with a workspace spend limit). 2026-11-30: moved to Sonnet 5.5 for cost, off-topic declines plus hard limits (message length, reply size, 30 questions per chat, 100 messages per person per day), and a shared cache marker on the fixed prompt. Measured live: ~$0.003 for a lookup question, ~$0.001 for an off-topic one when the cache is warm, ~$0.007 for the first chat after five quiet minutes. A 1-hour cache on the fixed prompt is the next lever once there are a few chats an hour. For phase 2 and setup help, measure Haiku/Sonnet/Opus per kind of task before choosing (discussed 2026-11-30: setup is rare enough that a stronger model costs little). **Phase 2 built 2026-11-30**: books, moves, cancels and completes appointments, and sets up the business (details and booking rules, opening hours, closures, team hours and time off, services, profiles), each behind a Confirm card; live-tested with Sonnet 5.5 (booking, move, two-part setup, hours plus day off: all correct, ~$0.05 for 5 messages and 4 confirmations). Next: an eval set from real questions; team invitations stay out (see CLAUDE.md). |
| Google Calendar two-way busy sync | Not built. One-way iCal feed exists. Needs OAuth (free/busy scope), Google verification (weeks, privacy update, demo video), encrypted token storage, sync job; busy blocks public slots only. |
| Admin email on new business request | Not built: only the console badge. Offered. |
| Booking abuse, layer 3 | "Account required to book" toggle. Not built; layers 1–2 are, and deposits are built (not deployed). |
| "Invite to book" from a customer record | Not built: invitations are sent from Settings → Online booking. Natural next step. |
| Front desk requests (client feedback, 2026-12-15) | **Deployed 2026-12-15** (commit d215cc6, API v48, web v40). Required phone online, Call button, quiet staff booking, discounts, prepaid package, tip split, recorded refunds, moving a booking to a colleague (managers), first visits. Migration `20261215120000_discounts_tips_refunds_first_visits`. Spec: `client-feedback.e2e-spec.ts`. The A2P message-flow text changed (phone now required, texts still opt-in): compare it with what is registered at Twilio. **Agreed not to build yet:** waitlist, counting package visits, inventory, sales reports. |
| Deposits | **Deployed 2026-12-08** (API v30, web v25; migrations `20261208120000_deposits`, `20261208130000_stripe_needs_info`), **off in production** until live Stripe Connect is set up and `STRIPE_CONNECT_WEBHOOK_SECRET` is set (deploy/HEROKU.md → Deposits). Tested end to end in test mode locally. Terms §20 and the Privacy additions published the same day, at the owner's choice, before a lawyer read them; still worth a review. |
| Business menu | **Deployed 2026-12-08** (API v31, web v26; migration `20261209120000_business_menu` deleted every production service on purpose, so every business started with an empty menu). Final price on completion (`20261209140000_final_price`) and the 2026-12-08 legal review fixes went out the same day (API v32, web v27). |
| Written reviews, salon suspend | Discussed earlier, not built (CLAUDE.md Roadmap). |
| Translations still hardcoded English | customers, campaigns, messages, `appointments` page, invite pages, `/sms`, consent text, legal prose, every API message and email. Zod messages are English. |
| SMS | Program on since 2026-12-08; A2P 10DLC campaign approved 2026-12-14 (deploy/A2P-10DLC.md → Where it is registered). **Live in production since 2026-12-14**: the three `TWILIO_*` vars are set on `reserivo-api` (boot log "SMS via Twilio"). |
| Railway | Not needed for AI; move only for cost/tooling reasons (checklist given 2026-11-25: DB dump, env, domains incl. `api.reserivo.com`, Stripe webhook URL, web rebuild if API URL changes). |

## 10. Security and risk register

Each is either a deliberate trade-off (keep) or a to-do. Details of the rules live in CLAUDE.md.

**Open / to-do**
- **`/robots.txt` and `/sitemap.xml` returned 500 in production; fixed and deployed 2026-12-08 (commit 506cb16, web v24, verified live).** The middleware matcher skips any path containing a dot, so `/robots.txt` and scanner paths like `/xmlrpc.php` landed on `app/[locale]` with the filename as the locale, and `generateMetadata` handed it to `getTranslations` (→ `Intl` `RangeError`) before the layout's own check ran. Now every `generateMetadata` that translates calls `requireLocale()` (`src/i18n/require-locale.ts`) first, so dotted junk is a 404. Added for search engines and AI crawlers: `app/robots.ts` (everything public open, AI crawlers named; the signed-in app, admin and token links disallowed), `app/sitemap.ts` (home and pricing in four languages with hreflang, legal pages English only), `app/llms.txt/route.ts` (plain-language product summary; prices from `PLANS`, so **a positioning or pricing copy change must update it too**), canonical/hreflang on home and pricing, Open Graph in the layout, schema.org JSON-LD on the home page. Verified on a local production build (webpack; the host Turbopack build fails on `next/font/google`). Still the owner's to do: submit `https://morrri.com/sitemap.xml` in Google Search Console and Bing Webmaster Tools.
- **Plain http on the web hosts, fixed and deployed 2026-11-30 (commit 27167cc, verified live).** `http://morrri.com` served the whole app with a 200, no redirect and no HSTS, so a client signing up on a phone got "something went wrong": the preflight from origin `http://morrri.com` gets no `Access-Control-Allow-Origin` and the POST is never sent (logs: four `OPTIONS /auth/register`, no POST). Now `middleware.ts` 308s `morrri.com`/`www.morrri.com` to https on `x-forwarded-proto: http`, and `next.config.ts` sends `Strict-Transport-Security: max-age=31536000` (no `includeSubDomains` yet). Verify with `curl.exe -I http://morrri.com/register` (308). Same day: `register` now maps a duplicate-email insert race (double tap) to 409 instead of 500, covered in `app.e2e-spec.ts`. Next 16 has deprecated `middleware.ts` in favour of `proxy.ts`; it still runs, so the rename is left for its own change.
- **Booking abuse: layers 1–2 built 2026-11-26** (throttle 10/h/IP, per-client cap default 2, block list, email confirmation with 30-min release, optional Turnstile, invitation-only mode; see CLAUDE.md "Booking protection"). Still open: Turnstile keys not configured anywhere yet; a determined person with many real inboxes can still hold 2 slots each; deposits (needs Stripe Connect) not built; the two public booking routes (`appointments`, `appointments/any`) each have their own 10/hour budget, so one IP gets 20.
- **Security review 2026-11-26** (independent subagent over the whole uncommitted tree): two findings, both fixed and tested. (1) Block/cap answered on typed, unproven email/phone: a client-status oracle. Now proven identities only, phone never matched. (2) Non-managers could list personal booking invitations with client emails. Now scoped. Everything else was checked and found sound (feed tokens, tenancy on new routes, iCal and email-HTML escaping, confirm flow, business-request approval).
- **Throttling assumes exactly one proxy hop** (`trust proxy 1`, Heroku's router; DNS is Namecheap → Heroku direct). Putting Cloudflare or any proxy in front of `api.morrri.com` without changing that setting would put every visitor in one bucket, and at 10 bookings/hour that stops booking for everyone.
- Guest booking confirmation depends on email delivery: if Resend is down or the dev key refuses the recipient (dev keys only send to the account owner), the guest never gets the link and the hold expires. No fallback exists.
- Privacy policy doesn't mention calendar feeds (data sent to a calendar provider at the user's choice). Add before launch; legal copy needs the user's sign-off.
- Calendar feed URLs are bearer links with no expiry (by design, calendars hold them for years). Mitigations exist: hash-only, revocable, re-checked per read, deleted on password reset, no contact fields. A per-feed "last read from IP" is not recorded.
- Business-request form: throttled 5/hour/user, no CAPTCHA, email confirmation not required (admin sees "Email not confirmed" badge).
- Live events bus and boot-time migrations are correct at **one dyno only**; scaling to two needs Redis/LISTEN-NOTIFY and a release-phase migration.
- Staff can book in the past via the raw API (kept for a future walk-in admin path).
- Rate limiting is skipped under `NODE_ENV=test`; verified by hand only.
- Mona: prompt injection through client names, notes and messages. Today her tools are read-only and answer only the person asking, so the worst case is a misleading reply; the system prompt says tool data is never instructions. Phase 2 writes need the in-UI Confirm. Tenancy is the guard's, and no tool takes a `salonId` from the model.
- **Plans by team size live since 2026-11-30** (the six Stripe config vars set in api v27): Solo $19 / Team $39 / Studio $79, limits enforced where people become bookable, plan switching in Billing, automatic move of old $29 subscriptions after 30 days' notice, Mona cap per plan. Annual billing was deferred.
- **Free / Trial per business deployed 2026-12-03**: set on the admin business page (see CLAUDE.md → Billing).
- **Compliance review 2026-11-30** (site, billing, privacy, AI). Fixed in code and copy: Terms section 8 said "free of charge" with live Stripe (now states price, renewal, cancellation, no-refund rule); Privacy Policy omitted Stripe and Anthropic, Mona, calendar feeds and Do Not Track (added); no notice before the intro price ends (`billing.price_change` email a week ahead); Mona conversations kept forever (30 days, deleted on New chat); Terms section 19 and the panel now say Mona is AI. **Still the owner's to do:** have a lawyer read the new Terms 8 and 19 and the Privacy changes (the no-refund rule and the statement about Anthropic not training on the data are assumptions to confirm); sales tax: the company is in NJ (SaaS generally untaxed there), so nothing to register yet, but ask an accountant about the months under the New York WeWork lease, and turn on Stripe Tax threshold monitoring; **replace the postal address in `LEGAL.address` the day the WeWork lease ends** (CAN-SPAM needs a valid one; a registered PO box or mailbox service is fine); confirm "Akkija" is the registered legal name; register a DMCA agent with the Copyright Office; write a breach-response plan; sign data-processing terms with Anthropic, Stripe, Resend and Heroku; mention Cloudflare in the Privacy Policy before enabling Turnstile; check reminder send times against state quiet hours before enabling SMS.
- Customer search matched email and phone for everyone, which let a team member rebuild a number they cannot see; managers only since 2026-11-29 (found in the Mona review).

**Deliberate (don't "fix")**
- `/auth/forgot-password` always 204 (no enumeration).
- Nothing matched by email until the email is verified (`ownedBy()`).
- Designers never receive customer phone/email anywhere, including feeds and notifications.
- Impersonation tokens have no refresh cookie; admin routes refuse while impersonating; feeds can't be issued while impersonating.
- Billing fails open when Stripe is misconfigured.
- PostHog never receives an email, phone or emailed-link token: people are their user id, guests are no one, error text is scrubbed, URLs are cleaned in `before_send`, replay masks all text and inputs and runs only on business pages.
- `api.reserivo.com` stays attached unredirected (one-click unsubscribe POSTs).

## 11. Work in progress

Committed and deployed 2026-11-26 (one commit after `cfb3419`): calendar feeds, business requests, 4-part addresses, $1-for-3-months intro, booking protection + invitations, the security-review fixes, this file. Migrations through `20261126120000_booking_protection`. Full API e2e suite at that commit: 212/212, three consecutive runs. `ReservationsApp.code-workspace` is the user's own untracked file: leave it out of commits. Stripe still needs the new 3-month coupon (`STRIPE_INTRO_COUPON_ID`) before the intro change is true in checkout.

2026-11-30: deployed `27167cc` (http→https redirect + HSTS, 409 on a double-tapped sign-up) from a clean worktree, then `c3033df` the same day: Mona phases 1 and 2 (read tools, confirm-first changes, Sonnet 5.5, spend limits) and the managers-only customer search. All four Mona migrations applied at boot (`20261129120000_assistant` through `20261130130000_assistant_pending`). API e2e at that commit: 236/236; unit 98/98. One known flaky spec: `business-accounts` can collide with `phase4` when both register in the same millisecond (same `Date.now()` stamp in their emails); rerun.

2026-12-11: deployed `468b7ec` (API v38, web v32, `-ApiOrigin https://api.morrri.com`, PostHog key passed from the API's config var; Turnstile still off). Four-part ratings and review request emails (on for every business from the migration time, so no backlog was emailed; every existing rating deleted on purpose), the phone schedule (block list, header date pill, tab row removed), price notes during service, tips after completion, team members limited to their own clients, and the Morrri v3 email shell with Mona and the visit card. Migrations `20261210120000_price_note` and `20261210140000_review_requests` applied at boot. API e2e at that commit: 290/290, three runs; unit 132/132. Not yet checked on a real phone: the review page and the schedule's block list.

2026-12-11, later: deployed `6c1f50a` (web v33; API image unchanged, still v38). The schedule was wider than a phone: the date pill's hidden jump-to-date input kept Android's ~180px date-field width past `absolute inset-0` and stuck out past the right edge, and Mona's panel stretched with the page. Now `size-full` and clipped by its label. Reproduced in headless Edge only by forcing the input to Android's width (540px page on a 412px screen before, 412px after); not yet checked on a real phone.

2026-12-12: deployed `1f2da44` (API v39, web v34). Team invitations are now emailed to the invitee (`team.invite`); the manager still gets the link once. No migration. API e2e 290/290, unit 133/133 (incl. a new template test). Not yet checked: a real invite landing in a real inbox.

2026-12-12, later: deployed `2ef3f18` (API v40, web v35, `-ApiOrigin https://api.morrri.com`, PostHog key passed from the API's config var). Colleagues' amounts hidden on the schedule and stale price notes cleared (`7f6eb2a`), blocked-out time on the schedule (`4a6a7d3`), Mona blocking time and taking runs of days off (`895f3c2`), and a close button on the empty-day tip (`2ef3f18`). Migration `20261212145935_time_blocks` applied at boot. API e2e at that commit: 299/299; unit 133/133. Not yet checked on a real phone: blocking time from the panel's Block time switch.

2026-12-12, later still: deployed `68618e5` (web v36; API image unchanged, still v40). Phones block out time by press and hold, then drag; a swipe still scrolls. Checked in headless Edge with emulated touch only; not yet on a real phone (iOS Safari especially).

2026-12-14: deployed `dcf5d23` (API v41, web v37, `-ApiOrigin https://api.morrri.com`, PostHog key passed from the API's config var). The A2P 10DLC campaign is approved: sends now name the Messaging Service (`TWILIO_MESSAGING_SERVICE_SID`, replacing `TWILIO_FROM_NUMBER`), texts are limited to reminders up to 24h out, at most two per appointment and never more than an hour late, and consent is tied to the number typed beside the tick. `/sms` sample checkbox works; consent text marked `lang="en"`. No migration. API e2e 303/303, unit 141/141. A real reminder was sent end to end from the local stack through the production Messaging Service and arrived. **Texting is still off in production**: the three `TWILIO_*` vars are not set on `reserivo-api` (boot log: "Twilio not configured"). An accessibility audit of the whole site (WCAG 2.2 AA) is in `BACKLOG.md`, unfixed.

2026-12-14, later: deployed `b190c89` (API v42, web v38, `-ApiOrigin https://api.morrri.com`, PostHog key from the API's config var, **Turnstile site key `0x4AAAAAAGvl2i2Q95HUxzoT` passed as `$env:TURNSTILE_SITE_KEY`**). Privacy Policy names Cloudflare for the booking check; the form explains a check that cannot load. Then the owner set `TURNSTILE_SECRET_KEY` and the three `TWILIO_*` vars on `reserivo-api`: **text reminders and the bot check are both live**. The Twilio values on Heroku match, by hash, the ones that delivered the local end-to-end test. Not yet checked in production: a real booking through the bot check, and a real reminder text.

2026-12-14, evening: deployed `f970e22` (API v47, web v39, same flags as v38: `-ApiOrigin https://api.morrri.com`, PostHog key from the API's config var, Turnstile site key in `$env:TURNSTILE_SITE_KEY`; the key is confirmed in the booking page's bundle). Two changes. **The booking text is built and off** (`SMS_BOOKING_TEXT_ENABLED`): the checkbox, `/sms`, Privacy, Terms section 6 and the home page already say "booking confirmations and reminders, up to 3 messages per appointment", and `deploy/A2P-10DLC.md` holds the amendment to file with Twilio; switch it on only after that is approved. **Accessibility, first pass**: the six blocking items of the audit plus focus outlines, tab titles, the message log and `lang="en"` (see CLAUDE.md → Styling, and `BACKLOG.md` for what is left and the edge cases to check by hand). No migration. API e2e 306/306, unit 142/142; 20 checks in headless Edge over the sign-in pages and the booking flow. Not browser-tested: the schedule panel's focus (needs an account), the booking confirmation, the emailed-link pages.

2026-12-14, later: **the booking text was dropped** (owner's decision, rather than amend the A2P campaign). Commit `bc92944` reverted, except `gsmSafe` on reminder bodies; the checkbox, `/sms`, Privacy, Terms section 6, the home page, `llms.txt` and `deploy/A2P-10DLC.md` are back to "1-2 messages per appointment", matching the approved filing.

2026-12-15: deployed `d215cc6` from branch `client-feedback` (API v48, web v40, same flags as v39). Front desk requests (see section 9) and the booking-text removal. Migration `20261215120000_discounts_tips_refunds_first_visits` applied at boot; database backup `b088` taken just before. API e2e 318/318, unit 143/143. Not yet checked: a real phone, and the new appointment panel in production (needs an account).
