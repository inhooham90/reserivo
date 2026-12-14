# Deploying Morrri to Heroku

> **Renaming to morrri.com (September 2026): in progress.** The product was
> called Reserivo, and everything below still describes the live reserivo.com
> setup. The Heroku apps, database and internal names keep `reserivo`; only
> what users see changes. In order:
>
> 1. At the registrar for morrri.com, and on Heroku:
>    `heroku domains:add morrri.com -a reserivo-web`, the same for `www.morrri.com`,
>    and `heroku domains:add api.morrri.com -a reserivo-api`. Point each DNS
>    record at the target Heroku prints, wait for ACM to issue certificates,
>    then add the three records to `deploy/check-dns.ps1`.
> 2. **Keep `reserivo.com`, `www.reserivo.com` and `api.reserivo.com` attached.**
>    The web middleware 301s the old web hosts to the same path on morrri.com,
>    so printed booking links and emailed links keep working. The API must keep
>    answering on `api.reserivo.com` without a redirect: every email already
>    sent carries a one-click `List-Unsubscribe` URL there, mail clients POST
>    to it and will not follow a redirect, and CAN-SPAM needs it to keep working.
> 3. Verify `morrri.com` in Resend the same way as below: apex, DKIM at
>    `resend._domainkey.morrri.com`, `send.morrri.com` as return path, and no SPF
>    at the apex. Probe with one send before switching.
> 4. Create the `team@morrri.com` mailbox. The site prints it as the support,
>    copyright and accessibility contact.
> 5. `heroku config:set -a reserivo-api WEB_URL=https://morrri.com CORS_ORIGIN=https://morrri.com PUBLIC_API_URL=https://api.morrri.com "EMAIL_FROM=Morrri <noreply@morrri.com>"`,
>    then rebuild the web image with `-ApiOrigin https://api.morrri.com`, since
>    the API origin is baked into the bundle.
> 6. Everyone signs in once: cookies do not cross from one domain to another.
> 7. Resubmit the SMS campaign per `deploy/A2P-10DLC.md`.
>
> When it is done, update the table and sections below to the new domains and
> remove this note.

Two Heroku apps built from the Dockerfiles already in this repo, `reserivo-api`
and `reserivo-web`, plus Heroku Postgres. Roughly $19/month: two Basic dynos at
$7 and an `essential-0` database at $5.

**This is live on its custom domains.** Every step below is done, including
DNS, certificates and backups. It is kept as the record of how the stack is
put together and how to rebuild it.

| | |
|---|---|
| Web | https://reserivo.com (and www) |
| API | https://api.reserivo.com |
| Heroku origins | `reserivo-web-95d8b262c913`, `reserivo-api-e04c6a11001e` |

Email is live: Resend is configured and sending as `noreply@reserivo.com`.
Text reminders are live since 2026-12-14 (A2P 10DLC campaign approved, Twilio
values set). The Turnstile bot check on booking is live the same day.

Everything below is idempotent. Re-running a step is never destructive except
where it says otherwise.

> **Shell.** Commands are written for **PowerShell**, because that is what this
> project is developed on. PowerShell is not bash: `\` is not a line
> continuation (the backtick is), and an unquoted comma turns one argument into
> an array. Both bite on `heroku config:set`, so the commands below avoid them
> entirely. If you prefer bash, Git Bash is installed and the usual `\` and
> `$(...)` forms work there.

## Before you start

- `heroku login`
- Docker running
- A Resend-verified sending domain. **`reserivo.com` itself is the verified
  one**, not a subdomain: Resend signs with DKIM at
  `resend._domainkey.reserivo.com` and uses `send.reserivo.com` only as the
  bounce return path, which it sets up itself. Google Workspace mail is
  unaffected because the apex carries no SPF record of its own
- DNS for `reserivo.com` is at **Namecheap**, not Google Admin

## 1. Create the apps

```powershell
heroku create reserivo-api --stack container
heroku create reserivo-web --stack container
heroku addons:create heroku-postgresql:essential-0 -a reserivo-api
```

The add-on sets `DATABASE_URL` on the API app. Never set it by hand — Heroku
rotates the credentials in it.

## 2. Configure the API

Build the list first, then pass it in one go. This is the reliable way to do it
in PowerShell: every value is quoted, so commas and slashes stay literal, and
there are no line-continuation characters to get wrong.

```powershell
$acc = node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
$ref = node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"

$vars = @(
  "NODE_ENV=production",
  "DATABASE_SSL=no-verify",
  "JWT_ACCESS_SECRET=$acc",
  "JWT_REFRESH_SECRET=$ref",
  "WEB_URL=https://reserivo.com",
  "PUBLIC_API_URL=https://api.reserivo.com",
  "CORS_ORIGIN=https://reserivo.com,https://www.reserivo.com",
  "SITE_ADMIN_EMAILS=james@akkija.com",
  "RESEND_API_KEY=re_your_key_here",
  "EMAIL_FROM=Reserivo <noreply@reserivo.com>"
)

heroku config:set -a reserivo-api @vars
```

Generate the two signing secrets fresh and never reuse them between
environments. Rotating either signs everyone out.

**Do not set `PORT`.** Heroku assigns it per dyno and the app reads it.

`CORS_ORIGIN` is a comma-separated allowlist and must name **every** origin a
browser will load the app from. Miss `www` and the site looks fine until
someone types it, then every API call fails. `WEB_URL` stays a single canonical
origin because it builds the invite links people receive. `PUBLIC_API_URL` is
the API's own public origin; campaign emails put it in the one-click
`List-Unsubscribe` header, which Gmail and Yahoo POST to directly.

`DATABASE_SSL=no-verify` is required. Heroku Postgres demands TLS but presents a
certificate signed by its own CA, which Node will not trust. This encrypts the
traffic without verifying the certificate. It is the accepted trade on Heroku
because the hop stays inside their network. The default is `off`, so nothing
silently downgrades anywhere else.

Without `RESEND_API_KEY` the app boots fine and writes every email to the log
instead of sending it, so account confirmation and password reset silently do
nothing. The boot log says which it picked: `Email via Resend` or
`No RESEND_API_KEY — notifications are logged only`.

`EMAIL_FROM` **must be on a domain verified in Resend** or every send is
rejected with a 403. The production key is send-only, so it cannot list
domains — the only way to find out which are verified is to attempt a send. A
rejected attempt delivers nothing, so probing is safe:

```powershell
$body = @{ from = "Reserivo <noreply@reserivo.com>"; to = @("you@example.com"); subject = "check"; text = "check" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri https://api.resend.com/emails -Body $body -ContentType application/json -Headers @{ Authorization = "Bearer $env:RESEND_API_KEY" }
```

Text reminders stay off until all three Twilio values are set, and the app is
happy that way:

```powershell
heroku config:set -a reserivo-api TWILIO_ACCOUNT_SID=AC... TWILIO_AUTH_TOKEN=... TWILIO_MESSAGING_SERVICE_SID=MG...
```

`TWILIO_MESSAGING_SERVICE_SID` is the service holding the approved A2P 10DLC
campaign (deploy/A2P-10DLC.md → Where it is registered), not a phone number:
Twilio sends from a number in that service's sender pool.

### Billing (Stripe)

Billing is off until `STRIPE_SECRET_KEY` is set: nothing is charged and no
business is paused. **The moment it is set, every business without a live
subscription or grace period stops taking online bookings**, so create the
Stripe objects first. Do it in test mode (`sk_test_…`) once end to end
before the live keys.

In the Stripe dashboard:

1. **Product** "Morrri" with a recurring **Price** of $29.00 / month → `STRIPE_PRICE_ID` (`price_…`). Give the product the **tax code** `txcd_10103001` (Software as a service, business use). New accounts have *Managed Payments* on by default, and without a tax code every checkout is refused with "the product tax code is missing"; the app surfaces that as a 502 "Checkout could not be started".
2. **Coupon** for the intro offer: amount off $28.00 USD, duration *Repeating*, 3 months → `STRIPE_INTRO_COUPON_ID`. It makes the first three invoices $1. Stripe coupons cannot be edited after creation, so changing the length means a new coupon and a new ID. Leave the variable unset to drop the offer; the billing page stops mentioning it.
3. **Coupon** for the free six months: 100% off, *Repeating*, 6 months. Give it a **Promotion code** customers type (e.g. `FREE6`), with *first-time order only* and an expiry or redemption limit as you like. No config var: the API looks codes up by name.
4. **Customer portal** (Settings → Billing → Customer portal): save it once, allowing card updates, invoice history and cancellation at period end. Until it is saved the Manage billing button fails.
5. **Webhook** endpoint `https://api.morrri.com/billing/webhook` (or the current API host) with the events
   `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`
   → its signing secret is `STRIPE_WEBHOOK_SECRET` (`whsec_…`).
6. **Smart retries / dunning** (Settings → Billing → Subscriptions): pick what happens when retries run out. *Cancel* or *mark unpaid* both pause online booking; until then a `past_due` business keeps taking bookings.

```powershell
heroku config:set -a reserivo-api STRIPE_SECRET_KEY=sk_live_... STRIPE_PRICE_ID=price_... STRIPE_INTRO_COUPON_ID=... STRIPE_WEBHOOK_SECRET=whsec_...
```

### Plans by team size (Solo, Team, Studio)

Three plans replace the single $29 plan: **Solo $19** (1 person taking appointments), **Team $39** (2 to 9) and **Studio $79** (10 or more). The numbers live in `PLANS` in `packages/shared/src/billing.ts`; Stripe must match them. Until the three prices below are configured, the API keeps selling the $29 plan exactly as before, **but the pricing page and Terms already describe the three plans, so set this up before deploying the web app.**

In the Stripe dashboard, in **live mode**:

1. **Product catalog → the Morrri product → Add another price**, three times: $19.00, $39.00 and $79.00, each *Recurring, monthly, USD*. Copy each price id (`price_…`).
2. **Coupons → New**, three times, each *Amount off*, *Duration: Repeating, 3 months*: **$18.00 off** (Solo), **$38.00 off** (Team), **$78.00 off** (Studio). That makes every plan $1 a month for its first three months. Copy each coupon id.
3. Leave the old $29 price and its $28 coupon in place. `STRIPE_PRICE_ID` must stay set: it is how subscriptions bought on the old plan are recognised.
4. The restricted API key needs **write** access to Subscriptions (to change a plan) as well as the access it has today.

Then set them together:

```powershell
heroku config:set -a reserivo-api STRIPE_PRICE_SOLO=price_... STRIPE_PRICE_TEAM=price_... STRIPE_PRICE_STUDIO=price_... STRIPE_INTRO_COUPON_SOLO=... STRIPE_INTRO_COUPON_TEAM=... STRIPE_INTRO_COUPON_STUDIO=...
```

The API checks all six at boot and logs an ERROR (and stops enforcing billing, as with any broken Stripe setup) if one does not exist for the key. What happens once they are set:

- **New subscriptions** get the smallest plan that covers the people taking appointments, counting invitations out to such people, with that plan's intro coupon.
- **Adding a person beyond the plan is refused** with a message naming the plan needed. A manager switches plan under Settings → Billing (two presses); the difference is prorated onto the next invoice. Nothing ever upgrades by itself.
- **Mona's monthly allowance follows the plan**: $5 Solo, $20 Team, $40 Studio. `MONA_MONTHLY_CAP_USD` only applies while plans are not configured.
- **Subscriptions on the old $29 plan are moved automatically.** An hourly sweep emails the managers (`billing.plan_change`) with the plan for their team's size and a date 30 days out, and after those 30 days changes the price without proration, so it first shows on the next renewal. A subscription still in its $1 months waits until they end. To see who is affected: `heroku pg:psql -a reserivo-api -c "select name, \"subscriptionPlan\", \"planMigrationNoticeAt\" from salons where \"subscriptionStatus\" in ('active','trialing','past_due')"`. There is no per-business switch to keep one on $29: the sweep would move it again. An exception needs a hold flag added in code first.

### Sales tax (Stripe Tax)

Subscriptions are charged without sales tax until this is switched on. The company is registered in New Jersey, which generally does not tax software-as-a-service (confirm with an accountant). About twenty other states do, New York among them, but only once the company has a physical presence there or its sales there pass that state's threshold (New York: $500,000 and 100 sales a year; most others: $100,000). The WeWork lease in New York counts as a presence while it runs; ask the accountant about those months. Stripe Tax can monitor the thresholds without charging anything.

1. When a state's threshold is reached (or there is a presence there), register with that state's tax department.
2. In the Stripe dashboard: **Tax → Get started**, set the origin address, add each registration, and set the product's tax category to *Software as a service (SaaS) – business use*.
3. Then, and only then: `heroku config:set -a reserivo-api STRIPE_AUTOMATIC_TAX=true`. With the variable on and Stripe Tax off, every checkout fails.

Checkout then asks for a billing address and adds the tax Stripe calculates. Subscriptions that already exist are not changed; turn on automatic tax for each one in the dashboard.

### Price-change notice

A week before a business's discounted price ends (the intro months or a promo), its managers get a `billing.price_change` email with the date, the full price and how to cancel. The date comes from the subscription's discount in Stripe, recorded on each webhook event, so a subscription created before this shipped gets its date at its next monthly renewal event. The restricted Stripe key needs read access to subscriptions including discounts; without it syncing still works and only this email is lost.

### Deposits (Stripe Connect)

Businesses can take deposits from their clients into their **own** Stripe account (Connect *Standard*; we take no fee yet). Off until `STRIPE_CONNECT_WEBHOOK_SECRET` is set; Settings → Payments then says deposits aren't available. Do it all in **test mode first**, run one real test booking end to end, then repeat in live mode.

1. Stripe dashboard → **Connect → Get started**: choose *Platform*, accounts that onboard through Stripe (Standard). Fill in the platform profile (what Morrri does, that businesses are paid directly). Set the branding (name, icon, color) under Connect settings; it shows on onboarding and Checkout.
2. **Developers → Webhooks → Add endpoint**, and choose **"Events on Connected accounts"** (not "Your account"; Stripe sends Connect events only there):
   - URL: `https://api.morrri.com/billing/webhook/connect`
   - Events: `account.updated`, `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`
3. Copy that endpoint's signing secret (different from the subscription webhook's): `heroku config:set -a reserivo-api STRIPE_CONNECT_WEBHOOK_SECRET=whsec_...`
4. The restricted key (`STRIPE_SECRET_KEY`) needs write access to **Accounts, Account Links, Checkout Sessions and Refunds**, and the *Connect* permission. A missing permission surfaces as a 503 on Connect or on paying.
5. Test: as a manager, Settings → Payments → Connect Stripe, finish Stripe's test onboarding, turn on Take deposits, give one service a deposit, book it from the public page with card `4242 4242 4242 4242`, then cancel it and check the refund in the connected account's dashboard.

The page never waits on the webhook alone: returning from Stripe re-reads the account or the Checkout session. The webhook covers people who close the tab before the return.

### Bot check on booking (Cloudflare Turnstile, optional)

Off until both keys are set. In the Cloudflare dashboard → Turnstile → Add widget: hostname `morrri.com` (plus any old hosts that still serve the booking page), mode **Managed**. It gives a public **site key** and a **secret key**.

- The secret goes on the API: `heroku config:set -a reserivo-api TURNSTILE_SECRET_KEY=0x...`
- The site key is compiled into the web bundle, so it is a build argument: `$env:TURNSTILE_SITE_KEY = "0x..."` before `.\deploy\heroku-deploy.ps1` (or `TURNSTILE_SITE_KEY=0x... ./deploy/heroku-deploy.sh`), then redeploy the web image.

Set the secret and ship the web build with the site key in the same release. A secret without a site key in the page refuses every online booking ("complete the check"); a site key without the secret is harmless but checks nothing. If Cloudflare itself is unreachable, the API logs it and lets bookings through.

### Analytics and error tracking (PostHog, optional)

Off until the key is set: nothing loads in the browser and API errors are only logged. One key does both sides.

1. Sign up at posthog.com, choosing **US Cloud**, and stay on the free plan. With no card on file it cannot bill, so a spike is dropped rather than charged. Use one project for production only; dev stays without a key.
2. Project settings: turn on **Session replay** and **Exception autocapture**, and turn on **Discard client IP data** (the Privacy Policy says the IP address is used for location and then discarded, so this one is not optional). Under **Filter out internal and test users**, add the person property `is_site_admin = true`, so your own use stays out of the numbers.
3. The project API key (`phc_...`) is public. Set it on the API, and pass it to the web build:
   - `heroku config:set -a reserivo-api POSTHOG_KEY=phc_...`
   - `$env:POSTHOG_KEY = "phc_..."` before `.\deploy\heroku-deploy.ps1` (or `POSTHOG_KEY=phc_... ./deploy/heroku-deploy.sh`), then redeploy the web image.

What is sent, and what is held back, is described under "Analytics and error tracking" in CLAUDE.md. The Privacy Policy already describes it, so turning it on needs no copy change. Turning it off is the reverse: unset the config var and redeploy the web image without the key.

### Mona, the in-app assistant (optional)

Off until the key is set: the "Ask Mona" button stays hidden and nothing is called. Create a key in the Claude Console (console.anthropic.com → API keys), ideally in a workspace with its own spend limit, then:

```powershell
heroku config:set -a reserivo-api ANTHROPIC_API_KEY=sk-ant-...
# Optional: what one business may spend per calendar month (UTC), in dollars. Default 20.
heroku config:set -a reserivo-api MONA_MONTHLY_CAP_USD=20
```

Setting a config var restarts the dyno; no rebuild is needed, since the web page asks the API whether Mona is on. **Kill switch:** `heroku config:set -a reserivo-api MONA_ENABLED=false` hides her everywhere without removing the key; `true` (or unsetting it) brings her back. Spend per business per month is in the `assistant_usage` table (`costMicros` is micro-dollars).

After setting the key, ask her one question and watch `heroku logs --tail -a reserivo-api`. A wrong or revoked key shows as "Something went wrong" in the panel and an `AuthenticationError` in the log, while her status still reports available. The tests run against a stub, so that first question is also the first check that the live API accepts her request.

## 3. Configure the web app

```powershell
heroku config:set -a reserivo-web NODE_ENV=production API_URL_INTERNAL=https://api.reserivo.com
```

`API_URL_INTERNAL` is what server components call. On Heroku the two apps are
separate, so it is the public API origin rather than an internal hostname.

## 4. Custom domains

The three domains are **already added to Heroku**:

```powershell
heroku domains:add api.reserivo.com -a reserivo-api
heroku domains:add reserivo.com -a reserivo-web
heroku domains:add www.reserivo.com -a reserivo-web
```

### The Namecheap records

Namecheap → Domain List → **reserivo.com** → Manage → **Advanced DNS** → Host
Records. Every target is unique to its hostname; they are not interchangeable.

| Type            | Host  | Value                                                          | TTL       |
|-----------------|-------|----------------------------------------------------------------|-----------|
| ALIAS Record    | `@`   | `shrouded-date-wddud7nwy26fs7oobbnhwnew.herokudns.com`         | Automatic |
| CNAME Record    | `www` | `fluffy-pear-ag5mahj9uo2nishg2b24o413.herokudns.com`           | Automatic |
| CNAME Record    | `api` | `cylindrical-mayflower-k5gfadg9r54dnju25v7n9nmq.herokudns.com` | Automatic |

A root domain cannot be a CNAME. Namecheap's **ALIAS Record** type is the way
round it and works on their BasicDNS, which is what this domain uses
(`pdns1/pdns2.registrar-servers.com`).

### Delete these if present

Namecheap adds them to new domains and both will fight the records above:

- **CNAME `www` → `parkingpage.namecheap.com`**
- **URL Redirect Record on `@`**

Also turn off any Domain Parking on the domain.

### Do not touch these

`reserivo.com` is a Google Workspace alias domain. Mail to it dies if these
go, and Google may un-verify the domain:

| Type | Host | Value                                                                 |
|------|------|-----------------------------------------------------------------------|
| MX   | `@`  | `1 smtp.google.com`                                                   |
| TXT  | `@`  | `google-site-verification=C2GXEfisVKykn-ohOFva6KXElwGU4sULlyRkjsbBThU` |

Resend will ask for its own records on a `send` subdomain. Those are additive
and safe to add in the same sitting.

### After DNS resolves

Certificates are issued automatically, then the app has to be told its real
origins. The web image must be rebuilt because the API origin is compiled into
the browser bundle.

```powershell
heroku certs:auto:enable -a reserivo-api
heroku certs:auto:enable -a reserivo-web

heroku config:set -a reserivo-api WEB_URL=https://reserivo.com
heroku config:set -a reserivo-web API_URL_INTERNAL=https://api.reserivo.com

.\deploy\heroku-deploy.ps1 -ApiOrigin https://api.reserivo.com
```

`CORS_ORIGIN` already lists both `reserivo.com` and `www.reserivo.com`, so it
needs no change.

## 5. Deploy

```powershell
.\deploy\heroku-deploy.ps1 -ApiOrigin https://reserivo-api-e04c6a11001e.herokuapp.com
```

In bash: `API_ORIGIN=... ./deploy/heroku-deploy.sh`.

Once `api.reserivo.com` resolves, pass that as `-ApiOrigin` instead and
re-run. The web image has to be rebuilt for the switch because the API origin
is compiled into the browser bundle.

The API dyno runs `prisma migrate deploy` before starting the server, so the
schema comes up to date on its own. The script releases the API first for that
reason.

## 6. Check it worked

```powershell
heroku logs --tail -a reserivo-api     # expect the migrations, then "API listening"
curl.exe -sS https://api.reserivo.com/health
```

Use `curl.exe`, not `curl` — in PowerShell the bare name is an alias for
`Invoke-WebRequest`, which takes different arguments.

Then in a browser: sign up, create a salon, open its public booking page, and
confirm the verification email arrives.

## 7. Turn on backups before real bookings exist

```powershell
heroku pg:backups:schedule DATABASE_URL --at "04:00 America/New_York" -a reserivo-api
heroku pg:backups:schedules -a reserivo-api
```

Take one manually before any risky change:
`heroku pg:backups:capture -a reserivo-api`.

## Rolling back

```powershell
heroku releases -a reserivo-api
heroku rollback -a reserivo-api
```

Rollback reverts the **code**, not the database. A release that added a
migration stays migrated, which is fine because every migration so far is
additive. Before shipping one that drops or rewrites a column, capture a backup
first and assume rollback will not save you.

## Gotchas

- **A missing certificate looks like a CORS bug.** Before ACM issued, the
  browser fell back to `http://reserivo.com`, which is not in `CORS_ORIGIN`
  and never will be. The symptom was an `OPTIONS` preflight returning 204 with
  no `Access-Control-Allow-Origin` header and no `POST` following it, which
  reads as "I cannot create an account". Fix the certificate, never widen the
  allowlist to plain http.
- **Split the app across two herokuapp.com subdomains and sessions break.**
  `herokuapp.com` is on the Public Suffix List, so `reserivo-web-*` and
  `reserivo-api-*` are different *sites* and the refresh cookie
  (`SameSite=Lax`) is dropped. `reserivo.com` and `api.reserivo.com` share a
  registrable domain, so the custom domains are what make login actually work.

- **PowerShell parsing.** Unquoted commas become arrays and `\` is not a line
  continuation, which is why step 2 builds an array and splats it. If you hit
  `Missing argument in parameter list`, that is what happened.
- **`error from registry: unsupported`.** Heroku's registry is fussy in three
  ways and gives this one error for all of them. The decisive one is that
  Docker Desktop's containerd image store writes **OCI manifests** and Heroku
  only accepts Docker Schema 2 — the push uploads every layer, then fails on the
  manifest. The scripts build straight to the registry with
  `--output type=image,oci-mediatypes=false,push=true`, plus
  `--provenance=false --sbom=false` (no attestations) and
  `--platform linux/amd64`. Do not drop any of it, and do not split it back
  into `docker build` then `docker push` — that re-exports the image and
  loses the media type.
- **Native stderr aborts PowerShell scripts.** `docker` and `heroku` write
  notices to stderr, and Windows PowerShell turns those into terminating errors
  when stderr is redirected under `$ErrorActionPreference = "Stop"`. A
  "heroku update available" notice was enough to kill a good deploy. The script
  relaxes the preference around native calls and checks `$LASTEXITCODE`
  instead.
- **Migrations run at dyno boot.** Fine at one dyno. If you ever scale past one,
  move them to a release-phase image instead, or two dynos will race.
- **Dyno filesystems are ephemeral.** Nothing is written to disk, so this costs
  nothing today. Keep it that way.
- **The `web` process type.** Both apps release a process literally named `web`.
  That is Heroku's name for the internet-facing dyno, not a reference to our web
  app.
- **Rate limiting depends on `trust proxy`**, which is on in production. Without
  it every request would look like it came from Heroku's router and the whole
  internet would share one bucket.
