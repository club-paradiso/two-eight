/** Input checks for values that end up in URLs, storage paths or auth requests. */

const BLOB_KEY = /^[\w.:-]+$/;
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Deliberately basic: one @, no whitespace, a dot in the domain. The mail server has the last word.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class SyncInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncInputError';
  }
}

/** A blob key becomes the last segment of a storage path, so it may never contain a separator. */
export function isValidBlobKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    BLOB_KEY.test(value) &&
    // "." and ".." match the character class but are path navigation, not names.
    !/^\.+$/.test(value)
  );
}

export function assertBlobKey(value: unknown): asserts value is string {
  if (!isValidBlobKey(value)) throw new SyncInputError('Invalid media key.');
}

export function isValidUserId(value: unknown): value is string {
  return typeof value === 'string' && USER_ID.test(value);
}

/** Trims and lower-cases; returns null when the address cannot be valid. */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || !EMAIL.test(email)) return null;
  return email;
}

/** One-time codes are short digit strings (Supabase: 6 by default, configurable up to 10). */
export function normalizeOtp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const token = value.replace(/\s+/g, '');
  return /^\d{6,10}$/.test(token) ? token : null;
}

/** `${userId}/${blobKey}` — the only object path shape the storage policies allow. */
export function mediaObjectPath(userId: string, blobKey: string): string {
  if (!isValidUserId(userId)) throw new SyncInputError('Invalid user id.');
  assertBlobKey(blobKey);
  return `${userId}/${blobKey}`;
}
