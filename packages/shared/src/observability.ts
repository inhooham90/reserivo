/**
 * Email addresses and phone-shaped numbers out of free text before it leaves
 * for PostHog. Error messages are written by code, but some interpolate what
 * a person typed, and an error tracker is not where a client's contact
 * details belong. Used by the API's reporter and the browser's before_send.
 */
export function scrubPersonal(text: string): string {
  return text
    .replace(/[^\s@"'<>()]+@[^\s@"'<>()]+\.[a-z]{2,}/gi, '[email]')
    .replace(/(?:\+?\d{1,2}[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, '[number]');
}
