# Helpers shared by the compose checks in this directory (issue #181).
# Trivy has no parser of its own for compose files, so the checks read them as
# plain YAML; these turn compose's two syntaxes into one.
package user.exocortex.compose_lib

import rego.v1

services := object.get(input, "services", {})

as_list(value) := value if is_array(value)

as_list(value) := [] if not is_array(value)

# A volume entry in either syntax, as its source path.
volume_source(entry) := split(entry, ":")[0] if is_string(entry)

volume_source(entry) := object.get(entry, "source", "") if is_object(entry)
