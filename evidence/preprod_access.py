"""Read a preprod project credential as data and bind it to its HTTPS origin."""

from dataclasses import dataclass, field
import json
import re

from formats import read_file, require, Unavailable

DEMETER = "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0"
BLOCKFROST = "https://cardano-preprod.blockfrost.io/api/v0"


@dataclass(frozen=True)
class ProjectAccess:
    endpoint: str
    key: str = field(repr=False)

    def for_url(self, endpoint):
        require(endpoint.rstrip("/") == self.endpoint, "preprod credential and history endpoint differ")
        return self.key


def project_access(project_id, demeter_key):
    if not project_id:
        return None
    if project_id == demeter_key:
        return ProjectAccess(DEMETER, project_id)
    require(project_id.startswith("preprod"), "select Demeter explicitly or configure a preprod Blockfrost project ID")
    return ProjectAccess(BLOCKFROST, project_id)


def demeter_access(path):
    # The operator file contains one JSON string assignment, with optional comments.
    try:
        lines = [line.strip() for line in read_file(path, 4096, secret=True).decode().splitlines()]
        assignment, = [line for line in lines if line and not line.startswith("#")]
        name, sep, value = assignment.partition("=")
        key = json.loads(value)
        if (name == "DEMETER_API_KEY" and sep and type(key) is str
                and re.fullmatch(r"[A-Za-z0-9_-]{8,63}", key)):
            return ProjectAccess(DEMETER, key)
    except (OSError, ValueError, Unavailable):
        pass
    raise Unavailable("expected an owner-only Demeter credential file")
