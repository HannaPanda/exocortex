# METADATA
# title: A compose service switches off seccomp, AppArmor or SELinux
# description: The kernel's own confinement is what stands behind every other setting.
# custom:
#   id: EXO-COMPOSE-006
#   avd_id: EXO-COMPOSE-006
#   severity: HIGH
#   short_code: keep-confinement
#   recommended_action: Remove the security_opt entry.
#   input:
#     selector:
#       - type: yaml
package user.exocortex.compose_006

import rego.v1

import data.user.exocortex.compose_lib as lib

deny contains res if {
	some name
	some option in lib.as_list(object.get(lib.services[name], "security_opt", []))
	regex.match(`^(seccomp[:=]unconfined|apparmor[:=]unconfined|label[:=]disable|systempaths[:=]unconfined)$`, option)
	res := result.new(sprintf("Service '%s' sets %s.", [name, option]), {})
}
