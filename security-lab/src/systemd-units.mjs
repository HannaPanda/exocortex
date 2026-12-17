/**
 * systemd unit files as JSON, for Trivy's custom checks (issue #181, stage 2).
 *
 * Trivy reads Dockerfiles, Kubernetes and Terraform, but not a unit file, so
 * the checks in `security-lab/trivy/checks/systemd_*.rego` read this shape
 * instead:
 *
 *   { "exocortexUnit": { "name": "exocortex-api.service",
 *                        "sections": { "Service": { "User": ["johanna"], … } } } }
 *
 * Every key keeps all of its values in file order, because systemd lets a key
 * repeat (InaccessiblePaths, Environment) and an empty assignment reset the
 * list; the checks read the last value where only that one counts. Pure, so
 * the unit test can feed it text.
 */

/**
 * @param {string} text the unit file
 * @returns {Record<string, Record<string, string[]>>}
 */
export function parseUnit(text) {
  /** @type {Record<string, Record<string, string[]>>} */
  const sections = {};
  let current = null;
  let pending = '';
  for (const raw of text.split('\n')) {
    // A trailing backslash continues the line; systemd joins with a space.
    const line = pending + raw.trim();
    if (line.endsWith('\\')) {
      pending = `${line.slice(0, -1).trim()} `;
      continue;
    }
    pending = '';
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    const section = /^\[([^\]]+)\]$/.exec(line);
    if (section !== null) {
      current = section[1];
      sections[current] ??= {};
      continue;
    }
    const assignment = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (assignment === null || current === null) continue;
    const [, key, value] = assignment;
    (sections[current][key] ??= []).push(value);
  }
  return sections;
}

/**
 * @param {string} name the unit's file name, e.g. `exocortex-api.service`
 * @param {string} text the unit file
 */
export function unitAsJson(name, text) {
  return { exocortexUnit: { name, sections: parseUnit(text) } };
}
