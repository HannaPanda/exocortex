# METADATA
# title: A compose service publishes a port beyond the loopback address
# description: A port on every interface bypasses nginx, TLS and the host firewall's intent.
# custom:
#   id: EXO-COMPOSE-003
#   avd_id: EXO-COMPOSE-003
#   severity: HIGH
#   short_code: loopback-ports-only
#   recommended_action: Bind the port to 127.0.0.1 and let nginx be the one public door.
#   input:
#     selector:
#       - type: yaml
package user.exocortex.compose_003

import rego.v1

import data.user.exocortex.compose_lib as lib

deny contains res if {
	some name
	some entry in lib.as_list(object.get(lib.services[name], "ports", []))
	is_string(entry)
	not regex.match(`^(127\.0\.0\.1|\[::1\]):`, entry)
	res := result.new(sprintf("Service '%s' publishes '%s' beyond 127.0.0.1.", [name, entry]), {})
}

deny contains res if {
	some name
	some entry in lib.as_list(object.get(lib.services[name], "ports", []))
	is_number(entry)
	res := result.new(sprintf("Service '%s' publishes port %v on every interface.", [name, entry]), {})
}

deny contains res if {
	some name
	some entry in lib.as_list(object.get(lib.services[name], "ports", []))
	is_object(entry)
	object.get(entry, "published", null) != null
	not object.get(entry, "host_ip", "") in {"127.0.0.1", "::1"}
	res := result.new(sprintf("Service '%s' publishes a port beyond 127.0.0.1.", [name]), {})
}
