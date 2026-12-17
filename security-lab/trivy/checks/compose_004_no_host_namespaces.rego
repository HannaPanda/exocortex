# METADATA
# title: A compose service shares a namespace with the host
# description: The host's network, process or IPC namespace removes the isolation a container exists for.
# custom:
#   id: EXO-COMPOSE-004
#   avd_id: EXO-COMPOSE-004
#   severity: HIGH
#   short_code: no-host-namespaces
#   recommended_action: Use a compose network and the container's own namespaces.
#   input:
#     selector:
#       - type: yaml
package user.exocortex.compose_004

import rego.v1

import data.user.exocortex.compose_lib as lib

deny contains res if {
	some name
	some key in ["network_mode", "pid", "ipc", "userns_mode", "uts"]
	object.get(lib.services[name], key, "") == "host"
	res := result.new(sprintf("Service '%s' sets %s: host.", [name, key]), {})
}
