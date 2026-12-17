# METADATA
# title: A long-running service runs as root
# description: A daemon that answers anything runs as an account of its own; root is for oneshots that need it.
# custom:
#   id: EXO-UNIT-001
#   avd_id: EXO-UNIT-001
#   severity: HIGH
#   short_code: no-root-daemon
#   recommended_action: Set User= and Group= to an unprivileged account.
#   input:
#     selector:
#       - type: json
package user.exocortex.systemd_001

import rego.v1

import data.user.exocortex.systemd_lib as lib

deny contains res if {
	lib.is_service
	not lib.oneshot
	lib.runs_as_root
	res := result.new(sprintf("%s runs as root.", [lib.name]), {})
}
