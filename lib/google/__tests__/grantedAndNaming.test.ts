import { describe, expect, it } from 'vitest';
import { appForUrl, appsNeedingSignIn, ORIGINAL_SCOPES, scopesFor, GOOGLE_APPS } from '../scopes';
import { apiMessage } from '../client';

describe('only a newly switched-on app asks for sign-in again', () => {
  it('asks for nothing when every switched-on app is already granted', () => {
    expect(appsNeedingSignIn(ORIGINAL_SCOPES, ['gmail', 'calendar', 'drive'])).toEqual([]);
  });

  it('asks only for the app that was switched on, and leaves the others alone', () => {
    expect(appsNeedingSignIn(ORIGINAL_SCOPES, ['gmail', 'calendar', 'drive', 'docs'])).toEqual(['docs']);
    expect(appsNeedingSignIn(ORIGINAL_SCOPES, ['files'])).toEqual(['files']);
  });

  it('asks when a scope of an already-on app is missing', () => {
    const granted = scopesFor(['calendar', 'drive']);
    expect(appsNeedingSignIn(granted, ['gmail', 'calendar'])).toEqual(['gmail']);
  });

  it('an app whose scope is granted under a wider one is not asked again', () => {
    const granted = [...ORIGINAL_SCOPES, ...GOOGLE_APPS.docs.scopes];
    expect(appsNeedingSignIn(granted, ['docs'])).toEqual([]);
  });
});

describe('a refusal names the app and its switch', () => {
  it('maps each Google address to its app', () => {
    expect(appForUrl('https://gmail.googleapis.com/gmail/v1/users/me/messages')).toBe('gmail');
    expect(appForUrl('https://www.googleapis.com/calendar/v3/calendars/primary/events')).toBe('calendar');
    expect(appForUrl('https://www.googleapis.com/drive/v3/files?q=x')).toBe('drive');
    expect(appForUrl('https://docs.googleapis.com/v1/documents/abc')).toBe('docs');
    expect(appForUrl('https://sheets.googleapis.com/v4/spreadsheets/abc/values/A1')).toBe('sheets');
    expect(appForUrl('https://slides.googleapis.com/v1/presentations/abc')).toBe('slides');
    expect(appForUrl('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart')).toBe('files');
    expect(appForUrl('not a url')).toBeUndefined();
  });

  it('a 403 from Sheets says Sheets and where its switch is', () => {
    const words = apiMessage(403, 'https://sheets.googleapis.com/v4/spreadsheets/abc/values/A1');
    expect(words).toContain('Sheets');
    expect(words).toContain('Turn Sheets on in the Google card');
    expect(words).toContain('sign in again');
  });

  it('a 403 with no app still tells the person what to do', () => {
    expect(apiMessage(403)).toContain('sign in again');
  });
});
