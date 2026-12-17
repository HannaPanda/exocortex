# METADATA
# title: A compose service adds a powerful capability
# description: These capabilities each amount to most of root on the host.
# custom:
#   id: EXO-COMPOSE-005
#   avd_id: EXO-COMPOSE-005
#   severity: HIGH
#   short_code: no-powerful-capabilities
#   recommended_action: Drop the capability; if a service truly needs it, it needs a different design.
#   input:
#     selector:
#       - type: yaml
package user.exocortex.compose_005

import rego.v1

import data.user.exocortex.compose_lib as lib

deny contains res if {
	some name
	some capability in lib.as_list(object.get(lib.services[name], "cap_add", []))
	upper(trim_prefix(capability, "CAP_")) in {"ALL", "SYS_ADMIN", "NET_ADMIN", "SYS_PTRACE", "SYS_MODULE", "DAC_READ_SEARCH", "SYS_RAWIO", "BPF"}
	res := result.new(sprintf("Service '%s' adds %s.", [name, capability]), {})
}
