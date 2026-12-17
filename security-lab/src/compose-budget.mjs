/**
 * The lab's memory footprint, read out of its compose file (issue #181).
 *
 * Docker applies each container's `mem_limit` itself, outside any scope
 * `scripts/memory-scope.sh` could open, so the lab's total is bounded by the
 * sum of those limits and by nothing else. This module adds them up so that
 * `lab.sh up` can refuse a compose file whose limits outgrow the budget, and a
 * unit test can refuse it before anybody starts it.
 *
 * Parsed by indentation rather than by a YAML library: the file is ours, its
 * shape is fixed, and the host-side scripts run before anything is installed
 * in a container.
 */

/**
 * Services that finish before the application starts (`depends_on` with
 * `service_completed_successfully`). They never run beside the four
 * application processes, so they count towards their own, earlier peak.
 */
export const ONE_SHOT_SERVICES = ['migrate', 'minio-init'];

/**
 * The static checks (profile `static`, stage 2). lab.sh runs them one after
 * another and refuses while the lab is up, so the largest of them is their
 * peak, and it never adds to the application's.
 */
export const STATIC_SERVICES = ['semgrep', 'trivy-db', 'trivy'];

/**
 * What runs against the application, one at a time: the suite's runner (with
 * its browser) and ZAP (stage 3a). lab.sh never starts them together, so the
 * larger of the two is what they add to the application's peak.
 */
export const SUITE_SERVICES = ['runner', 'zap'];

const UNIT = { k: 1 / 1024, m: 1, g: 1024 };

/** `448m` → 448, `1g` → 1024 (MiB). */
export function parseSize(value) {
  const match = /^(\d+(?:\.\d+)?)([kmg])$/i.exec(value.trim());
  if (match === null) throw new Error(`Not a memory size: ${value}`);
  return Number(match[1]) * UNIT[match[2].toLowerCase()];
}

/**
 * Every service with its `mem_limit` and `memswap_limit` in MiB, `null` where
 * the line is missing.
 *
 * @param {string} source the compose file
 * @returns {{ name: string, memLimit: number | null, swapLimit: number | null }[]}
 */
export function readServiceLimits(source) {
  const services = [];
  let inServices = false;
  let current = null;
  for (const line of source.split('\n')) {
    if (/^services:\s*$/.test(line)) {
      inServices = true;
      continue;
    }
    if (inServices && /^\S/.test(line) && !line.startsWith('#')) inServices = false;
    if (!inServices) continue;
    const service = /^ {2}([a-z][a-z0-9-]*):\s*$/.exec(line);
    if (service !== null) {
      current = { name: service[1], memLimit: null, swapLimit: null };
      services.push(current);
      continue;
    }
    if (current === null) continue;
    const memory = /^ {4}mem_limit:\s*(\S+)/.exec(line);
    if (memory !== null) current.memLimit = parseSize(memory[1]);
    const swap = /^ {4}memswap_limit:\s*(\S+)/.exec(line);
    if (swap !== null) current.swapLimit = parseSize(swap[1]);
  }
  return services;
}

/**
 * The three peaks: everything that runs at the same time as the application
 * (the larger of the runner and ZAP among it),
 * the preparation phase before it, and the largest static check.
 */
export function budgetOf(source) {
  const services = readServiceLimits(source);
  const missing = services.filter((service) => service.memLimit === null).map((s) => s.name);
  const swapping = services
    .filter((service) => service.memLimit !== null && service.swapLimit !== service.memLimit)
    .map((service) => service.name);
  const steady =
    services
      .filter(
        (service) =>
          !ONE_SHOT_SERVICES.includes(service.name) &&
          !STATIC_SERVICES.includes(service.name) &&
          !SUITE_SERVICES.includes(service.name),
      )
      .reduce((sum, service) => sum + (service.memLimit ?? 0), 0) +
    services
      .filter((service) => SUITE_SERVICES.includes(service.name))
      .reduce((largest, service) => Math.max(largest, service.memLimit ?? 0), 0);
  const infrastructure = ['postgres', 'redis', 'minio', 'gateway'];
  const preparation = services
    .filter((s) => ONE_SHOT_SERVICES.includes(s.name) || infrastructure.includes(s.name))
    .reduce((sum, service) => sum + (service.memLimit ?? 0), 0);
  const staticChecks = services
    .filter((service) => STATIC_SERVICES.includes(service.name))
    .reduce((largest, service) => Math.max(largest, service.memLimit ?? 0), 0);
  return {
    services,
    missing,
    swapping,
    peak: Math.max(steady, preparation, staticChecks),
    steady,
    preparation,
    staticChecks,
  };
}
