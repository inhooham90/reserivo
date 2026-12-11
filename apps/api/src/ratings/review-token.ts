import { createHash, randomBytes } from 'node:crypto';

/** A review link's token. Only its SHA-256 is stored, like every other emailed link. */
export const newReviewToken = () => randomBytes(32).toString('base64url');
export const hashReviewToken = (token: string) => createHash('sha256').update(token).digest('hex');
