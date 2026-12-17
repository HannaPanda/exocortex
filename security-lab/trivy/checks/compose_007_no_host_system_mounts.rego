# METADATA
# title: A compose service mounts a sensitive host directory
# description: The host's root, its configuration, its users' homes or its kernel interfaces.
# custom:
#   id: EXO-COMPOSE-007
#   avd_id: EXO-COMPOSE-007
#   severity: HIGH
#   short_code: no-host-system-mounts
#   recommended_action: Mount the one file or directory the service needs, read-only.
#   input:
#     selector:
#       - type: yaml
package user.exocortex.compose_007

import rego.v1

import data.user.exocortex.compose_lib as lib

deny contains res if {
	some name
	some entry in lib.as_list(object.get(lib.services[name], "volumes", []))
	source := lib.volume_source(entry)
	regex.match(`^(/|/etc(/.*)?|/root(/.*)?|/home(/[^/]*)?|/proc(/.*)?|/sys(/.*)?|/dev(/.*)?|/boot(/.*)?|/var/run|/run)$`, source)
	res := result.new(sprintf("Service '%s' mounts the host's %s.", [name, source]), {})
}
