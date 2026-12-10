/**
 * An in-memory stand-in for `SupabaseBackend` (records + email-code auth + media bucket),
 * used by the controller tests only. Records go through `FakeCloud`, so the real engine
 * runs against it unchanged. Nothing here is imported by the app.
 */

import type { SupabaseBackend } from '../supabase-backend';
import { SyncRemoteError, type SyncUser } from '../types';
import { SyncInputError, mediaObjectPath, normalizeEmail, normalizeOtp } from '../validation';
import type { FakeCloud, FakeConnection } from './fakes';

export const FAKE_OTP = '123456';

export class FakeBackend implements SupabaseBackend {
  readonly connection: FakeConnection;
  /** Objects in the bucket: path → size. */
  readonly objects = new Map<string, number>();
  readonly codesSent: string[] = [];
  readonly removed: string[] = [];
  deletedAccounts: string[] = [];
  /** Set to make the next media / auth call fail. */
  failNext: { op: 'remove' | 'upload' | 'deleteAccount' | 'verify'; error: Error } | null = null;
  private user: SyncUser | null;
  private readonly accounts: Map<string, SyncUser>;
  private readonly listeners = new Set<(user: SyncUser | null) => void>();

  constructor(
    readonly cloud: FakeCloud,
    accounts: readonly SyncUser[],
    signedIn: SyncUser | null = null,
  ) {
    this.accounts = new Map(accounts.map((account) => [account.email ?? account.id, account]));
    this.user = signedIn;
    this.connection = cloud.connect(signedIn?.id ?? '');
    this.connection.session = signedIn?.id ?? null;
  }

  private fail(op: NonNullable<FakeBackend['failNext']>['op']): void {
    if (this.failNext?.op === op) {
      const { error } = this.failNext;
      this.failNext = null;
      throw error;
    }
  }

  private setSession(user: SyncUser | null): void {
    this.user = user;
    this.connection.session = user?.id ?? null;
    for (const listener of Array.from(this.listeners)) listener(user);
  }

  private requireUser(): SyncUser {
    if (!this.user) throw new SyncRemoteError('Not signed in.', 'not-signed-in');
    return this.user;
  }

  get remote() {
    return this.connection;
  }

  auth: SupabaseBackend['auth'] = {
    getUser: async () => this.user,
    signInWithEmailOtp: async (email) => {
      const address = normalizeEmail(email);
      if (!address) throw new SyncInputError('Enter a valid email address.');
      this.codesSent.push(address);
    },
    verifyEmailOtp: async (email, token) => {
      this.fail('verify');
      const address = normalizeEmail(email);
      const code = normalizeOtp(token);
      if (!address) throw new SyncInputError('Enter a valid email address.');
      if (!code) throw new SyncInputError('Enter the code from the email.');
      if (code !== FAKE_OTP || !this.codesSent.includes(address)) throw new SyncRemoteError('Token has expired or is invalid', 'otp_expired');
      const user = this.accounts.get(address);
      if (!user) throw new SyncRemoteError('No such account in the fake.');
      this.setSession(user);
      return user;
    },
    signOut: async () => {
      this.setSession(null);
    },
    onChange: (callback) => {
      this.listeners.add(callback);
      callback(this.user);
      return () => {
        this.listeners.delete(callback);
      };
    },
    deleteAccount: async () => {
      const user = this.requireUser();
      this.fail('deleteAccount');
      for (const path of Array.from(this.objects.keys())) if (path.startsWith(`${user.id}/`)) this.objects.delete(path);
      this.deletedAccounts.push(user.id);
      this.setSession(null);
    },
  };

  media: SupabaseBackend['media'] = {
    upload: async (blobKey, blob, opts = {}) => {
      const user = this.requireUser();
      const path = mediaObjectPath(user.id, blobKey);
      this.fail('upload');
      if (this.objects.get(path) === blob.size) {
        opts.onProgress?.(blob.size, blob.size);
        return { path, skipped: true };
      }
      opts.onProgress?.(Math.floor(blob.size / 2), blob.size);
      if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      this.objects.set(path, blob.size);
      opts.onProgress?.(blob.size, blob.size);
      return { path, skipped: false };
    },
    signedUrl: async (blobKey) => `https://fake.invalid/${mediaObjectPath(this.requireUser().id, blobKey)}?token=t`,
    remove: async (blobKey) => {
      const path = mediaObjectPath(this.requireUser().id, blobKey);
      this.fail('remove');
      this.objects.delete(path);
      this.removed.push(path);
    },
    exists: async (blobKey) => {
      const size = this.objects.get(mediaObjectPath(this.requireUser().id, blobKey));
      return size === undefined ? null : { sizeBytes: size };
    },
  };
}
