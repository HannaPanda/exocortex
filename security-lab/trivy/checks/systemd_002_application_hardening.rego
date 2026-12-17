# METADATA
# title: An application unit lost its hardening
# description: >-
#   The four units serving eXocortex run with no new privileges, a read-only
#   system and repository, no home, a private /tmp, no Docker socket and no
#   ReadWritePaths (ADR-081, ADR-082). deploy.sh checks the running units; this
#   checks the files they are installed from.
# custom:
#   id: EXO-UNIT-002
#   avd_id: EXO-UNIT-002
#   severity: HIGH
#   short_code: application-hardening
#   recommended_action: Restore the property; a feature that needs to write gets a directory outside the repository.
#   input:
#     selector:
#       - type: json
package user.exocortex.systemd_002

import rego.v1

import data.user.exocortex.systemd_lib as lib

required := {
	"NoNewPrivileges": "true",
	"ProtectSystem": "strict",
	"ProtectHome": "true",
	"PrivateTmp": "true",
	"RestrictSUIDSGID": "true",
}

deny contains res if {
	lib.name in lib.application_units
	some key, wanted in required
	lib.last(key) != wanted
	res := result.new(sprintf("%s: %s is not %s.", [lib.name, key, wanted]), {})
}

deny contains res if {
	lib.name in lib.application_units
	count(lib.values("ReadWritePaths")) > 0
	res := result.new(sprintf("%s has ReadWritePaths.", [lib.name]), {})
}

deny contains res if {
	lib.name in lib.application_units
	not docker_socket_hidden
	res := result.new(sprintf("%s does not hide the Docker socket.", [lib.name]), {})
}

docker_socket_hidden if {
	some value in lib.values("InaccessiblePaths")
	contains(value, "/run/docker.sock")
}
