import { describe, expect, it } from 'vitest';

import { dropsNewBrowsingContexts } from './external-links';

const FIREFOX_ANDROID = 'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0';
const CHROME_ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const FIREFOX_DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
const SAFARI_IOS =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

describe('dropsNewBrowsingContexts (issue #352)', () => {
  it('is true only for Firefox on Android displayed as an installed app', () => {
    expect(dropsNewBrowsingContexts(FIREFOX_ANDROID, true)).toBe(true);
  });

  it('leaves Firefox on Android in an ordinary tab alone', () => {
    expect(dropsNewBrowsingContexts(FIREFOX_ANDROID, false)).toBe(false);
  });

  it('leaves every other browser alone, installed or not', () => {
    for (const userAgent of [CHROME_ANDROID, FIREFOX_DESKTOP, SAFARI_IOS]) {
      expect(dropsNewBrowsingContexts(userAgent, true)).toBe(false);
      expect(dropsNewBrowsingContexts(userAgent, false)).toBe(false);
    }
  });
});
