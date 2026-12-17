# METADATA
# title: A service may gain privileges
# description: Without NoNewPrivileges a setuid binary the service starts runs with more rights than the service.
# custom:
#   id: EXO-UNIT-005
#   avd_id: EXO-UNIT-005
#   severity: MEDIUM
#   short_code: no-new-privileges
#   recommended_action: Add NoNewPrivileges=true.
#   input:
#     selector:
#       - type: json
package user.exocortex.systemd_005

import rego.v1

import data.user.exocortex.systemd_lib as lib

deny contains res if {
	lib.is_service
	lib.last("NoNewPrivileges") != "true"
	res := result.new(sprintf("%s does not set NoNewPrivileges=true.", [lib.name]), {})
}
