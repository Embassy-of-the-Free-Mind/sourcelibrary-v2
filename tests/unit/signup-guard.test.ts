import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import type { Db } from 'mongodb';
import { inboxKey, inboxVariantsPattern, inboxAccountState } from '@/lib/signup-guard';
import { refusalOf } from '@/lib/signin-refusal';

describe('inboxKey (#1470, door 5)', () => {
  it('folds plus tags, case, Gmail dots and googlemail', () => {
    expect(inboxKey('Reader+lib1@Gmail.com')).toBe('reader@gmail.com');
    expect(inboxKey('r.e.a.d.e.r@googlemail.com')).toBe('reader@gmail.com');
    expect(inboxKey('first.last+x@uni.edu')).toBe('first.last@uni.edu'); // dots matter outside Gmail
  });
});

describe('inboxVariantsPattern', () => {
  const gmail = inboxVariantsPattern('reader+new@gmail.com');
  it('matches other spellings of the same Gmail inbox', () => {
    for (const e of ['reader@gmail.com', 'r.eader@gmail.com', 'reader+old@googlemail.com', 'READER@gmail.com']) {
      expect(gmail.test(e)).toBe(true);
    }
  });
  it('does not match other inboxes', () => {
    for (const e of ['reader2@gmail.com', 'xreader@gmail.com', 'reader@gmail.co', 'reader@evil-gmail.com']) {
      expect(gmail.test(e)).toBe(false);
    }
  });
  const uni = inboxVariantsPattern('first.last+x@uni.edu');
  it('outside Gmail, folds only the plus tag; dots and regex characters are literal', () => {
    expect(uni.test('first.last@uni.edu')).toBe(true);
    expect(uni.test('firstlast@uni.edu')).toBe(false);
    expect(uni.test('firstXlast@uni.edu')).toBe(false);
    expect(uni.test('first.last@uniXedu')).toBe(false);
  });
});

/** A users collection that applies the query's regex, as Mongo does. */
function fakeDb(emails: string[], { throws = false } = {}): Db {
  return {
    collection: () => ({
      find: (q: { email: { $regex: RegExp } }) => ({
        limit: () => ({
          toArray: async () => {
            if (throws) throw new Error('down');
            return emails.filter((e) => q.email.$regex.test(e)).map((email) => ({ email }));
          },
        }),
      }),
    }),
  } as unknown as Db;
}

describe('inboxAccountState (review of #1497, 2026-12-03)', () => {
  it('an account stored with capitals is the reader\'s own, not another spelling', async () => {
    expect(await inboxAccountState(fakeDb(['Jane.Doe@uni.edu']), 'jane.doe@uni.edu')).toBe('own');
  });
  it('another spelling of the inbox is found', async () => {
    expect(await inboxAccountState(fakeDb(['reader@gmail.com']), 'r.eader+x@googlemail.com')).toBe('other');
    expect(await inboxAccountState(fakeDb(['first.last@uni.edu']), 'first.last+lib@uni.edu')).toBe('other');
  });
  it('own wins when both exist', async () => {
    expect(await inboxAccountState(fakeDb(['reader@gmail.com', 'r.eader@gmail.com']), 'r.eader@gmail.com')).toBe('own');
  });
  it('no account, or a database error, is none', async () => {
    expect(await inboxAccountState(fakeDb(['reader2@gmail.com']), 'reader@gmail.com')).toBe('none');
    expect(await inboxAccountState(fakeDb(['reader@gmail.com'], { throws: true }), 'reader+x@gmail.com')).toBe('none');
  });
  it('the form can read both refusals from the link-send result', () => {
    expect(refusalOf({ error: 'InboxAlreadyUsed', status: 200 })).toBe('InboxAlreadyUsed');
    expect(refusalOf({ error: 'TooManyAccounts', status: 200 })).toBe('TooManyAccounts');
  });
});

describe('sign-in callback wiring', () => {
  const src = readFileSync(path.join(process.cwd(), 'src/lib/auth.ts'), 'utf8');
  const cb = src.slice(src.indexOf('async signIn({ user, email: emailStep })'));
  it('lets existing accounts through before any new-account check', () => {
    const existing = cb.indexOf('if (existingUser) return true');
    expect(existing).toBeGreaterThan(-1);
    expect(existing).toBeLessThan(cb.indexOf('inboxAccountState('));
    expect(existing).toBeLessThan(cb.indexOf('newAccountAllowedForIp('));
  });
  it('counts the network cap only on the account-creating step, not the link send', () => {
    expect(cb).toMatch(/if \(!emailStep\?\.verificationRequest\) \{\s*const ip = trustedClientIp/);
  });
});
