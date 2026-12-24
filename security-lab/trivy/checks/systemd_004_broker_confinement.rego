# METADATA
# title: The container broker lost its confinement
# description: >-
#   exocortex-sandbox holds the Docker socket, so it is the one unit whose
#   reach must be smallest: no network, no capabilities, no application tree
#   (ADR-081).
# custom:
#   id: EXO-UNIT-004
#   avd_id: EXO-UNIT-004
#   severity: HIGH
#   short_code: broker-confinement
#   recommended_action: Restore the property in deploy/systemd/exocortex-sandbox.service.
#   input:
#     selector:
#       - type: json
package user.exocortex.systemd_004

import rego.v1

import data.user.exocortex.systemd_lib as lib

required := {
	"NoNewPrivileges": "true",
	"ProtectSystem": "strict",
	"ProtectHome": "true",
	"PrivateTmp": "true",
	"RestrictAddressFamilies": "AF_UNIX",
	"IPAddressDeny": "any",
	"CapabilityBoundingSet": "",
	# The unit is a template (issue #417): scripts/render-deploy.mjs fills in the
	# directory the repository lies in, and its test checks the result.
	"InaccessiblePaths": "@EXOCORTEX_PARENT@",
}

deny contains res if {
	lib.name == "exocortex-sandbox.service"
	some key, wanted in required
	not lib.last(key) == wanted
	res := result.new(sprintf("%s: %s is not '%s'.", [lib.name, key, wanted]), {})
}

deny contains res if {
	lib.name == "exocortex-sandbox.service"
	count(lib.values("CapabilityBoundingSet")) == 0
	res := result.new(sprintf("%s does not empty CapabilityBoundingSet.", [lib.name]), {})
}

deny contains res if {
	lib.name == "exocortex-sandbox.service"
	lib.runs_as_root
	res := result.new(sprintf("%s runs as root.", [lib.name]), {})
}
