import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
  // Emits a self-contained server with only the traced dependencies, which is
  // what apps/web/Dockerfile ships. Without it the production image needs the
  // whole monorepo node_modules.
  output: "standalone",
  // Once a browser has seen the site over https, it never tries http again,
  // which the middleware's redirect alone cannot promise (a typed bare domain
  // still makes one http request first). Browsers ignore this header over
  // plain http, so local dev is unaffected. No includeSubDomains: nothing has
  // checked that every subdomain of both apexes serves https.
  async headers() {
    return [{ source: "/:path*", headers: [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] }];
  },
};

// Points next-intl at src/i18n/request.ts, which resolves the locale and loads
// its message table for every server render.
const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

export default withNextIntl(nextConfig);
