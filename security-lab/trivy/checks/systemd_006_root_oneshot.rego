# METADATA
# title: A oneshot service runs as root
# description: Allowed where the job needs it; each one is a place to look at when root's reach is reviewed.
# custom:
#   id: EXO-UNIT-006
#   avd_id: EXO-UNIT-006
#   severity: MEDIUM
#   short_code: root-oneshot
#   recommended_action: Run it as an unprivileged account if the job allows.
#   input:
#     selector:
#       - type: json
package user.exocortex.systemd_006

import rego.v1

import data.user.exocortex.systemd_lib as lib

deny contains res if {
	lib.is_service
	lib.oneshot
	lib.runs_as_root
	res := result.new(sprintf("%s runs as root.", [lib.name]), {})
}
