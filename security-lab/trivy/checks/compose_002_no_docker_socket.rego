# METADATA
# title: A compose service mounts the Docker or containerd socket
# description: Whoever holds the socket is root on the host (ADR-081); only the container broker may.
# custom:
#   id: EXO-COMPOSE-002
#   avd_id: EXO-COMPOSE-002
#   severity: CRITICAL
#   short_code: no-docker-socket
#   recommended_action: Ask exocortex-sandbox for a container instead of mounting the socket.
#   input:
#     selector:
#       - type: yaml
package user.exocortex.compose_002

import rego.v1

import data.user.exocortex.compose_lib as lib

deny contains res if {
	some name
	some entry in lib.as_list(object.get(lib.services[name], "volumes", []))
	source := lib.volume_source(entry)
	regex.match(`(docker|containerd)\.sock`, source)
	res := result.new(sprintf("Service '%s' mounts %s.", [name, source]), {})
}
