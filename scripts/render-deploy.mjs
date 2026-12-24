/**
 * Fills in what is different on every host in the files of `deploy/systemd`
 * and `deploy/nginx` (issue #417).
 *
 *   node scripts/render-deploy.mjs --out <directory>   # writes systemd/ and nginx/
 *   node scripts/render-deploy.mjs --show              # prints the values
 *
 * There is nothing to configure, because the installation already says all of
 * it: the repository's place, the account that owns it, and the host name in
 * `APP_URL`. `scripts/deploy.sh` installs the result as root, so every value is
 * held to a narrow pattern first and a placeholder nobody knows is an error.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE_DIRECTORIES = ['systemd', 'nginx'];

const PATTERNS = {
  ROOT: /^(?:\/[A-Za-z0-9._-]+){2,}$/,
  PARENT: /^(?:\/[A-Za-z0-9._-]+)+$/,
  USER: /^[a-z_][a-z0-9_-]{0,31}$/,
  DOMAIN:
    /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z][a-z0-9-]*[a-z0-9]$/,
};

/** Directories the units hide from the application, so it cannot live there. */
const HIDDEN = /^\/(?:home|root|run|tmp|var\/tmp)(?:\/|$)/;

/** `APP_URL` as the `.env` names it; the last assignment wins, quotes come off. */
function appUrl(environmentFile) {
  const lines = environmentFile.split('\n').filter((line) => /^\s*APP_URL\s*=/.test(line));
  const raw = (lines.at(-1) ?? '').replace(/^[^=]*=/, '').trim();
  return raw.replace(/^(["'])(.*)\1$/, '$2');
}

/** The values of one installation, or an error that names the wrong one. */
export function deployValues({ root, user, environmentFile }) {
  const url = appUrl(environmentFile);
  if (!URL.canParse(url)) throw new Error('APP_URL in .env is missing or is no address.');
  const values = { ROOT: root, PARENT: dirname(root), USER: user, DOMAIN: new URL(url).hostname };
  for (const [name, pattern] of Object.entries(PATTERNS)) {
    if (!pattern.test(values[name])) {
      throw new Error(`"${values[name]}" cannot be used as ${name} in a unit or in nginx.`);
    }
  }
  if (HIDDEN.test(`${root}/`)) {
    throw new Error(
      `The units hide ${root} from the application. Use a place like /srv/exocortex.`,
    );
  }
  if (user === 'root')
    throw new Error('The repository belongs to root; the units need an account.');
  return values;
}

/** One file with every `@EXOCORTEX_<NAME>@` replaced. */
export function renderTemplate(source, values) {
  return source.replace(/@EXOCORTEX_([A-Z]+)@/g, (placeholder, name) => {
    if (!Object.hasOwn(values, name)) throw new Error(`Unknown placeholder ${placeholder}`);
    return values[name];
  });
}

/** Every template as `[relative path, rendered text]`. */
export function renderAll(directory, values) {
  return TEMPLATE_DIRECTORIES.flatMap((folder) =>
    readdirSync(join(directory, folder)).map((name) => {
      const path = join(folder, name);
      try {
        return [path, renderTemplate(readFileSync(join(directory, path), 'utf8'), values)];
      } catch (error) {
        throw new Error(`deploy/${path}: ${error.message}`, { cause: error });
      }
    }),
  );
}

function main(args) {
  const values = deployValues({
    root: repoRoot.replace(/\/$/, ''),
    user: execFileSync('stat', ['-c', '%U', repoRoot], { encoding: 'utf8' }).trim(),
    environmentFile: readFileSync(join(repoRoot, '.env'), 'utf8'),
  });
  if (args[0] === '--show') {
    for (const [name, value] of Object.entries(values)) console.log(`${name}=${value}`);
    return;
  }
  if (args[0] !== '--out' || args[1] === undefined) {
    throw new Error('Usage: node scripts/render-deploy.mjs --out <directory> | --show');
  }
  for (const [path, text] of renderAll(join(repoRoot, 'deploy'), values)) {
    mkdirSync(dirname(join(args[1], path)), { recursive: true });
    writeFileSync(join(args[1], path), text);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
