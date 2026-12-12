"""Identify a confirmed policy from the operator's release and one-shot seed."""

import hashlib
from pathlib import Path
import tempfile

from formats import Unavailable, HERE, command, encoded, hex_bytes, native, parse, read_file, require

BLUEPRINT = HERE.parent / "blueprint/plutus.json"


def template(raw, applied=False, version=1):
    doc = parse(raw)
    require(doc["preamble"]["plutusVersion"] == "v3", "unsupported policy language")
    module = "k0ngo_v2" if version == 2 else "k0ngo"
    deployment = "v2" if version == 2 else "types"
    entries = []
    for purpose in ("mint", "spend"):
        matches = [v for v in doc["validators"] if v["title"] == f"{module}.policy.{purpose}"]
        require(len(matches) == 1, "missing or ambiguous policy handler")
        (v,) = matches
        params = [(x["title"], x["schema"].get("$ref")) for x in v.get("parameters", [])]
        expect = [
            ("deployment", f"#/definitions/k0ngo~1{deployment}~1Deployment"),
            ("seed", "#/definitions/cardano~1transaction~1OutputReference"),
        ]
        require(params == ([] if applied else expect), "unexpected policy parameters")
        wire = v["compiledCode"]
        code = hex_bytes(wire, len(wire) // 2)
        h = hashlib.blake2b(b"\x03" + code, digest_size=28).hexdigest()
        require(h == v["hash"], "blueprint script hash differs")
        entries.append((code, h))
    require(entries[0] == entries[1], "mint and spend scripts differ")
    return entries[0][1]


def applied_policy(policy, seed):
    try:
        raw = read_file(BLUEPRINT, 512 * 1024)
    except FileNotFoundError as err:
        raise Unavailable("central blueprint missing, run just build-on-chain") from err
    version = policy["deployment"]["version"]
    require(template(raw, version=version) == policy["templateHash"], "blueprint differs from release pin")
    parameters = (
        native("v2-deployment-cbor" if version == 2 else "deployment-cbor", data=encoded(policy["deployment"])),
        native("seed-cbor", data=encoded(seed)),
    )
    code, binary_version = command(["aiken", "--version"], limit=128)
    require(code == 0 and binary_version.strip() == b"aiken v1.1.24+bacbeb3", "unsupported Aiken release")
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / "template.json"
        src.write_bytes(raw)
        for i, parameter in enumerate(parameters):
            dest = Path(tmp) / f"applied-{i}.json"
            code, _ = command(
                [
                    "aiken",
                    "blueprint",
                    "apply",
                    "-i",
                    src,
                    "-o",
                    dest,
                    "-m",
                    "k0ngo_v2" if version == 2 else "k0ngo",
                    "-v",
                    "policy",
                    parameter,
                ]
            )
            require(code == 0, "cannot apply approved deployment and seed")
            src = dest
        return template(read_file(src, 512 * 1024), applied=True, version=version)
