# Helpers shared by the systemd checks in this directory (issue #181).
# Trivy cannot read a unit file, so `security-lab/src/systemd-units.mjs`
# turns each unit under deploy/systemd into JSON first:
#   { "exocortexUnit": { "name": "...", "sections": { "Service": { "Key": ["value", ...] } } } }
# Every key maps to its values in file order; an empty assignment is "".
package user.exocortex.systemd_lib

import rego.v1

unit := input.exocortexUnit

name := unit.name

is_service if endswith(name, ".service")

service := object.get(unit.sections, "Service", {})

values(key) := object.get(service, key, [])

# The value that counts: the last assignment, as systemd reads it.
last(key) := values(key)[count(values(key)) - 1] if count(values(key)) > 0

last(key) := "" if count(values(key)) == 0

runs_as_root if last("User") in {"", "root", "0"}

oneshot if last("Type") == "oneshot"

application_units := {
	"exocortex-api.service",
	"exocortex-web.service",
	"exocortex-collaboration.service",
	"exocortex-worker.service",
}
