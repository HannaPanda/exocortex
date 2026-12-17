# METADATA
# title: A compose service runs privileged
# description: A privileged container holds every capability and every device of the host.
# custom:
#   id: EXO-COMPOSE-001
#   avd_id: EXO-COMPOSE-001
#   severity: CRITICAL
#   short_code: no-privileged
#   recommended_action: Remove privileged and add the one capability the service needs, if any.
#   input:
#     selector:
#       - type: yaml
package user.exocortex.compose_001

import rego.v1

import data.user.exocortex.compose_lib as lib

deny contains res if {
	some name
	lib.services[name].privileged == true
	res := result.new(sprintf("Service '%s' runs privileged.", [name]), {})
}
