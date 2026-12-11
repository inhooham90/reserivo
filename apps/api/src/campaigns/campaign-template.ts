import { LEGAL } from '@reserivo/shared';
import type { RenderedEmail } from '../notifications/templates.js';
import { esc } from '../notifications/templates.js';

export interface CampaignMail {
  salonName: string;
  subject: string;
  /** What the salon typed. Plain text; blank lines separate paragraphs. */
  body: string;
  unsubscribeUrl: string;
}

/**
 * A campaign as it goes out, and the reason campaigns do not reuse `render()`.
 *
 * Everything below the salon's own words is legally required and must not be
 * something a sender can edit away:
 *   - a working unsubscribe link (CAN-SPAM), in both the text and HTML parts
 *   - the operator's physical postal address (CAN-SPAM)
 *   - who sent it, so the message is not deceptive about its origin
 *
 * The one-click List-Unsubscribe headers that Gmail and Yahoo require of bulk
 * senders are set by MarketingMailer, not here — they are envelope, not body.
 */
export function renderCampaign(mail: CampaignMail): RenderedEmail {
  const paragraphs = mail.body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

  const text = [
    ...paragraphs,
    '—',
    `Sent by ${mail.salonName} using ${LEGAL.product}.`,
    `Unsubscribe from ${mail.salonName}, or from every business on ${LEGAL.product}: ${mail.unsubscribeUrl}`,
    `${LEGAL.legalName}, ${LEGAL.address}`,
  ].join('\n\n');

  const bodyHtml = paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 14px;font:16px/1.6 -apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif;color:#45445a">${esc(p).replace(/\n/g, '<br>')}</p>`,
    )
    .join('');

  const footer = `
    <hr style="margin:28px 0 16px;border:0;border-top:1px solid #dcdbee">
    <p style="margin:0 0 6px;font:13px/1.55 -apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif;color:#66657a">
      Sent by ${esc(mail.salonName)} using ${esc(LEGAL.product)}.
      <a href="${esc(mail.unsubscribeUrl)}" style="color:#66657a">Unsubscribe from ${esc(mail.salonName)}</a>, or from every business on ${esc(LEGAL.product)}.
    </p>
    <p style="margin:0;font:13px/1.55 -apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif;color:#66657a">
      ${esc(LEGAL.legalName)}, ${esc(LEGAL.address)}
    </p>`;

  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head><body style="margin:0;padding:32px 16px 40px;background:#e9e8fc"><div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:24px;padding:28px 32px 32px"><h1 style="margin:0 0 18px;font:500 30px/1.2 Newsreader,Georgia,serif;letter-spacing:-0.01em;color:#15141f">${esc(mail.salonName)}</h1>${bodyHtml}${footer}</div></body></html>`;

  return { subject: mail.subject, text, html };
}
