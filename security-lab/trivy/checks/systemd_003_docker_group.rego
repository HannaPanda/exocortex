# METADATA
# title: A unit other than the container broker joins the docker group
# description: The docker group is root on the host; only exocortex-sandbox holds it (ADR-081).
# custom:
#   id: EXO-UNIT-003
#   avd_id: EXO-UNIT-003
#   severity: HIGH
#   short_code: docker-group-broker-only
#   recommended_action: Ask the broker for a container instead.
#   input:
#     selector:
#       - type: json
package user.exocortex.systemd_003

import rego.v1

import data.user.exocortex.systemd_lib as lib

deny contains res if {
	lib.name != "exocortex-sandbox.service"
	some key in ["Group", "SupplementaryGroups"]
	some value in lib.values(key)
	"docker" in split(value, " ")
	res := result.new(sprintf("%s joins the docker group (%s).", [lib.name, key]), {})
}
