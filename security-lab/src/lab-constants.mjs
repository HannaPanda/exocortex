/**
 * The lab's fixed cast: who exists, in which workspace, with which role.
 *
 * Deterministic on purpose (issue #181). The ids, addresses and memberships
 * are the same on every run, so a failing case names the same principal each
 * time; only the passwords are new, generated into `.env.lab` on `up`.
 * Everything a test creates beyond this (pages, shares, tokens) is made over
 * HTTP by the suite's global setup, as the person it belongs to.
 *
 * Plain JavaScript without dependencies, because three different places read
 * it: the env generator and the database seed on the host, and the suite in
 * the runner container.
 */

/**
 * The one origin of the lab: the gateway, as nginx is in production.
 *
 * `localhost` rather than a name of its own, because the OAuth half of the
 * API (the MCP authorization server) refuses a plain-HTTP resource URL unless
 * it is a loopback one. Every process of the lab, the suite included, shares
 * the gateway's network namespace, so `localhost:8080` is that nginx for all
 * of them.
 */
export const LAB_ORIGIN = 'http://localhost:8080';

/**
 * The lab's object storage, by its compose name. In `.env.lab` for the
 * processes, and in the lab's web build for the Content Security Policy.
 */
export const LAB_STORAGE_ENDPOINT = 'http://minio:9000';

/**
 * Where `scripts/build-web.mjs` builds the web app for `LAB_ORIGIN`, relative
 * to apps/web: a sibling of `.next`, never `.next` itself, which is the
 * deployment's build (stage 3a of issue #181).
 */
export const LAB_WEB_DIST_DIR = '.next-lab';

/** Every address ends here, a domain reserved for tests (RFC 6761). */
export const LAB_EMAIL_DOMAIN = 'lab.exocortex.test';

/**
 * @typedef {object} LabUser
 * @property {string} key             how the suite names the account
 * @property {string} id              the user row's id
 * @property {string} name
 * @property {string} email
 * @property {'USER' | 'ADMIN'} role  the global role
 * @property {string} passwordVariable the `.env.lab` key holding the password
 */

/** @type {readonly LabUser[]} */
export const LAB_USERS = [
  {
    key: 'admin',
    id: 'lab0user0admin',
    name: 'Labor Admin',
    role: 'ADMIN',
  },
  { key: 'ownerA', id: 'lab0user0owner0a', name: 'Alpha Owner', role: 'USER' },
  { key: 'memberA', id: 'lab0user0member0a', name: 'Alpha Member', role: 'USER' },
  // Removed from Alpha by the revocation cases and put back by the next seed.
  { key: 'leaverA', id: 'lab0user0leaver0a', name: 'Alpha Leaver', role: 'USER' },
  // Switched off by the account cases and switched on again by the next seed.
  { key: 'victimA', id: 'lab0user0victim0a', name: 'Alpha Victim', role: 'USER' },
  // A member of no workspace: reaches Alpha only through a page grant.
  { key: 'guest', id: 'lab0user0guest', name: 'Page Guest', role: 'USER' },
  { key: 'ownerB', id: 'lab0user0owner0b', name: 'Beta Owner', role: 'USER' },
].map((user) => ({
  ...user,
  email: `${user.key.toLowerCase()}@${LAB_EMAIL_DOMAIN}`,
  passwordVariable: `LAB_PASSWORD_${user.key.replace(/([A-Z])/g, '_$1').toUpperCase()}`,
}));

/**
 * @typedef {object} LabWorkspace
 * @property {string} key
 * @property {string} id
 * @property {string} name
 * @property {string} slug
 * @property {Record<string, 'OWNER' | 'ADMIN' | 'MEMBER' | 'GUEST'>} members keyed by user key
 */

/** @type {readonly LabWorkspace[]} */
export const LAB_WORKSPACES = [
  {
    key: 'alpha',
    id: 'lab0workspace0alpha',
    name: 'Labor Alpha',
    slug: 'labor-alpha',
    members: { ownerA: 'OWNER', memberA: 'MEMBER', leaverA: 'MEMBER', victimA: 'MEMBER' },
  },
  {
    key: 'beta',
    id: 'lab0workspace0beta',
    name: 'Labor Beta',
    slug: 'labor-beta',
    members: { ownerB: 'OWNER' },
  },
];

/** The compose project, and the prefix of every container, network and volume it owns. */
export const LAB_PROJECT = 'exocortex-lab';

/**
 * The controlled target of the address-check cases (issue #178, stage 3b):
 * its address on the lab's `ssrf` network, in a block the check counts as
 * public and the lab claims for itself (compose.yml, `target/main.mjs`), and
 * the zone its name server answers.
 */
export const LAB_TARGET_PUBLIC_ADDRESS = '192.88.99.53';
export const LAB_TARGET_ZONE = 'ssrf.lab.test';
/** Where the suite reads the target's log of questions and requests. */
export const LAB_TARGET_CONTROL = `http://${LAB_TARGET_PUBLIC_ADDRESS}:8081`;

/**
 * The Telegram channel's Bot API in the lab (issue #211): the target again,
 * answering `/bot<token>/<method>` like Telegram and recording every call, so
 * the suite can say which chat heard what. The worker is pointed at it with
 * `TELEGRAM_API_BASE_URL`; nothing in the lab reaches Telegram.
 */
export const LAB_TELEGRAM_API_BASE = `http://${LAB_TARGET_PUBLIC_ADDRESS}`;
