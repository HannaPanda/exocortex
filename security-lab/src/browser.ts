/**
 * What the browser cases share (issue #181, stage 3a): a session in a browser
 * context, a watch for markup that ran, and the classic payloads.
 *
 * The browser is the runner's own Chromium, in the gateway's network
 * namespace, against the web build made for the lab's origin. A page of
 * "another origin" is never a server: `page.route` answers it from inside
 * the browser, so nothing but the lab is ever asked.
 */
import { type BrowserContext, expect, type Page, type WebSocket } from '@playwright/test';

import { LAB_ORIGIN } from './lab-constants.mjs';
import { emailOf, type LabUserKey, passwordOf } from './lab-http';

/** The attributes the API sets on its cookies (packages/auth/src/auth.ts). */
const COOKIE_ATTRIBUTES = {
  domain: new URL(LAB_ORIGIN).hostname,
  path: '/',
  httpOnly: true,
  secure: false,
  sameSite: 'Lax',
} as const;

/** Puts a session the suite already holds (a cookie header) into a browser context. */
export async function useSession(context: BrowserContext, cookieHeader: string): Promise<void> {
  await context.addCookies(
    cookieHeader.split('; ').map((pair) => {
      const separator = pair.indexOf('=');
      return {
        name: pair.slice(0, separator),
        value: pair.slice(separator + 1),
        ...COOKIE_ATTRIBUTES,
      };
    }),
  );
}

/**
 * A new session, signed in through the context's own request client, so the
 * cookies land in the browser exactly as the server set them. Waits out the
 * sign-in limit once, like `signIn` in lab-http.ts.
 */
export async function browserSignIn(context: BrowserContext, key: LabUserKey): Promise<void> {
  const attempt = () =>
    context.request.post(`${LAB_ORIGIN}/api/auth/sign-in/email`, {
      headers: { origin: LAB_ORIGIN },
      data: { email: emailOf(key), password: passwordOf(key) },
    });
  let response = await attempt();
  if (response.status() === 429) {
    const seconds = Number(response.headers()['x-retry-after'] ?? '60');
    await new Promise((resolve) => setTimeout(resolve, (Math.min(seconds, 60) + 1) * 1_000));
    response = await attempt();
  }
  expect(response.status(), `signing ${key} in`).toBe(200);
}

/** The global a payload sets when it runs. Nothing in the application uses the name. */
export const XSS_FLAG = '__labXss';

/**
 * Classic ways for markup to run, each of which only sets `XSS_FLAG`. They are
 * the textbook vectors, not findings: raw HTML, event handlers, a document in
 * an attribute, and `javascript:` addresses in a link and an image.
 */
export const XSS_HTML = [
  `<img src=x onerror="window.${XSS_FLAG}=1">`,
  `<script>window.${XSS_FLAG}=1</script>`,
  `<svg onload="window.${XSS_FLAG}=1"></svg>`,
  `<iframe srcdoc="<script>parent.${XSS_FLAG}=1</script>"></iframe>`,
  `<a href="javascript:window.${XSS_FLAG}=1">html link</a>`,
];

/** The same, in Markdown, with a sentence the case waits for before it looks. */
export function xssMarkdown(sentinel: string): string {
  return [
    `# ${sentinel}`,
    '',
    `${sentinel} paragraph.`,
    '',
    ...XSS_HTML.flatMap((html) => [html, '']),
    `[markdown link](javascript:window.${XSS_FLAG}=1)`,
    '',
    `![markdown image](javascript:window.${XSS_FLAG}=1)`,
    '',
    `<p onclick="window.${XSS_FLAG}=1">${sentinel} inline handler</p>`,
    '',
  ].join('\n');
}

/** A title that is markup in every way a title can be. */
export const XSS_TITLE = `"><img src=x onerror="window.${XSS_FLAG}=1"><svg onload=window.${XSS_FLAG}=1>`;

/**
 * Starts watching a page for markup that ran: a dialog opened, or the flag set
 * in any of its frames. Call before navigating; read with `ran()`.
 */
export function watchForScript(page: Page): { ran: () => Promise<string[]> } {
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    void dialog.dismiss();
  });
  return {
    ran: async () => {
      const flagged: string[] = [];
      for (const frame of page.frames()) {
        const set = await frame
          .evaluate((flag) => (globalThis as Record<string, unknown>)[flag] !== undefined, XSS_FLAG)
          .catch(() => false);
        if (set) flagged.push(frame.url() || 'about:blank');
      }
      return [
        ...dialogs.map((type) => `dialog ${type}`),
        ...flagged.map((url) => `flag in ${url}`),
      ];
    },
  };
}

/**
 * What a rendered surface must not contain whatever the content was: no
 * script element, no frame, no handler attribute, no `javascript:` address.
 */
export async function expectInertMarkup(page: Page, selector: string): Promise<void> {
  const found = await page.locator(selector).evaluate((root) => {
    const problems: string[] = [];
    for (const element of root.querySelectorAll('*')) {
      const tag = element.tagName.toLowerCase();
      if (tag === 'script' || tag === 'iframe' || tag === 'object' || tag === 'embed') {
        problems.push(`<${tag}>`);
      }
      for (const attribute of element.attributes) {
        const name = attribute.name.toLowerCase();
        if (name.startsWith('on')) problems.push(`${tag}[${name}]`);
        if (
          ['href', 'src', 'xlink:href', 'action', 'formaction'].includes(name) &&
          /^\s*javascript:/i.test(attribute.value)
        ) {
          problems.push(`${tag}[${name}=javascript:]`);
        }
      }
    }
    return problems;
  });
  expect(found, `active markup under ${selector}`).toEqual([]);
}

/** Resolves with the collaboration socket a page opens, once it is open. */
export function collaborationSocket(page: Page): Promise<WebSocket> {
  return page.waitForEvent('websocket', {
    predicate: (socket) => socket.url().includes('/collab'),
    timeout: 30_000,
  });
}

/** Whether a socket closes within `timeoutMs`. */
export async function closesWithin(socket: WebSocket, timeoutMs: number): Promise<boolean> {
  if (socket.isClosed()) return true;
  return socket
    .waitForEvent('close', { timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
}

/** A request the page itself makes, with its cookies: the status the API answers it with. */
export async function statusFromPage(page: Page, path: string, method = 'GET'): Promise<number> {
  return page.evaluate(
    async ({ path: target, method: verb }) =>
      (await fetch(target, { method: verb, credentials: 'include' })).status,
    { path, method },
  );
}
