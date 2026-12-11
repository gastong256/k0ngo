#!/usr/bin/env python3
"""Local K0NGO v1 generation, exhaustive verification and authorized issuance."""

from contextlib import contextmanager
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile

import covered
from policy_binding import applied_policy
from formats import (
    BUNDLE_SIZE,
    MAX_INT,
    Invalid,
    Unavailable,
    command,
    create_file,
    decimal,
    digest,
    encoded,
    fields,
    hex_bytes,
    native,
    parse,
    read_file,
    require,
    uint,
)
from settlement import Preprod, posix_sec, preprod_slot

SPKI_ED25519 = bytes.fromhex("302a300506032b6570032100")  # RFC 8410 SubjectPublicKeyInfo
USAGE = (
    "pipeline.py freeze | prove VRF.skey OUT.slots | verify PROOFS | attest PROOFS OUT.json"
    " | inspect PROOFS CERT | export PROOFS NEW_DIR [CERT] | import DIR"
)


@contextmanager
def trusted(reason):
    try:
        yield
    except (Invalid, Unavailable) as err:
        raise Unavailable(f"{reason} ({err})") from err
    except (ValueError, KeyError, TypeError, ArithmeticError, OSError) as err:
        raise Unavailable(reason) from err


def policy_at(root):
    with trusted("configured v1 policy unavailable or inconsistent"):
        p = fields(
            parse(read_file(root / "policy.json", 8192)),
            "version",
            "deployment",
            "deploymentId",
            "epoch",
            "pool",
            "attestorKey",
            "templateHash",
        )
        require(
            uint(p["version"]) == 1
            and native("deployment-id", data=encoded(p["deployment"])) == p["deploymentId"],
            "deployment differs from its independently installed ID",
        )
        hex_bytes(p["templateHash"], 28)
        hex_bytes(p["pool"], 28)
        hex_bytes(p["attestorKey"], 32)
        epoch = decimal(p["epoch"])
        require(3 <= epoch <= 2**32 - 1, "unsupported epoch")
        d = p["deployment"]
        start = decimal(d["systemStartMs"])
        opens = preprod_slot(start + decimal(d["checkpointSlot"]) * 100 + 999)
        cutoff = preprod_slot(start + (600 * epoch - 1320) * 100)
        last = ((start + 600 * (epoch + 1) * 100 + 999) // 1000) * 1000 + 172800000 + 1000
        require(opens < cutoff and last <= MAX_INT, "unsupported policy window")
        return p, opens, cutoff


def source_at(root):
    with trusted("configured node or history index unavailable"):
        s = fields(
            parse(read_file(root / "sources.json", 8192)),
            "coveredNode",
            "vrfVkey",
            "bootSlot",
            "inclusionSlot",
            "inclusionTx",
            "preprodUrl",
        )
        return {
            **s,
            "sourceDigest": digest(encoded(s)),
            "vrfVkey": root / s["vrfVkey"],
            "coveredNode": root / s["coveredNode"],
        }


def publish_directory(dest, files):
    dest = Path(dest)
    if dest.exists() or dest.is_symlink():
        raise Unavailable("output directory already exists")
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        stage = Path(tmp) / "files"
        stage.mkdir()
        for name, data in files.items():
            (stage / name).write_bytes(data)
        # A concurrently published nonempty directory cannot be replaced.
        stage.rename(dest)


def freeze(root, p, opens, cutoff):
    s = source_at(root)
    with trusted("cannot freeze context from the configured native node or entropy history"):
        ctx, obs = covered.snapshot(s["coveredNode"], s, p)
        anchor = Preprod(s["preprodUrl"]).anchor(obs["coveredHistory"]["anchorHash"], opens, cutoff, False)
        require(
            posix_sec(anchor["block"]["slot"]) * 1000 <= ctx["systemStartMs"] + s["inclusionSlot"] * 100,
            "covered transaction predates entropy",
        )
        obs["preprodAnchor"] = anchor
        ob = encoded(obs)
        ctx["observationSha256"] = digest(ob)
        cb = encoded(ctx)
        pins = encoded({"version": 1, "contextSha256": digest(cb), "observationSha256": digest(ob)})
    publish_directory(
        root / "frozen",
        {
            "context.json": cb,
            "observation.json": ob,
            "pins.json": pins,
            "source.sha256": s["sourceDigest"].encode(),
        },
    )
    return {"contextSha256": digest(cb), "observationSha256": digest(ob)}


class Frozen:
    def __init__(self, root, p):
        with trusted("frozen authority context unavailable or differs from policy"):
            loc = root / "frozen"
            self.context = read_file(loc / "context.json", 8192)
            self.observation = read_file(loc / "observation.json", 128 * 1024)
            self.pins = read_file(loc / "pins.json", 1024)
            ctx, obs = parse(self.context), parse(self.observation)
            pins = fields(parse(self.pins), "version", "contextSha256", "observationSha256")
            self.pin = digest(self.context)
            require(
                uint(pins["version"]) == 1
                and pins["contextSha256"] == self.pin
                and pins["observationSha256"] == digest(self.observation) == ctx["observationSha256"],
                "frozen bytes differ",
            )
            fields(
                obs,
                "version",
                "coveredChain",
                "settlement",
                "node",
                "cli",
                "nodeRelease",
                "gouroboros",
                "genesis",
                "eraHistory",
                "immutableTip",
                "epochNonce",
                "registered",
                "activePool",
                "stakeSet",
                "totalActiveStake",
                "coveredHistory",
                "preprodAnchor",
            )
            require(
                uint(obs["version"]) == 1
                and obs["coveredChain"] == "k0ngo-native-conway"
                and obs["settlement"] == "preprod"
                and obs["node"] == "11.0.1"
                and obs["cli"] == "11.0.0.0"
                and obs["nodeRelease"] == covered.NODE_REV
                and obs["gouroboros"] == "v0.225.4"
                and obs["genesis"] == ctx["genesis"]
                and obs["epochNonce"] == ctx["epochNonce"]
                and obs["registered"]["vrf"] == ctx["registeredVrfHash"]
                and obs["stakeSet"] == ctx["poolStake"]
                and obs["totalActiveStake"] == ctx["totalActiveStake"],
                "observation differs from native context",
            )
            covered.effective_stake(
                obs["registered"], obs["activePool"], ctx["totalActiveStake"], ctx["poolStake"]
            )
            d, epoch = p["deployment"], int(p["epoch"])
            chain = obs["coveredHistory"]
            fields(obs["preprodAnchor"], "block", "parent", "apiVersion", "checkpointHash")
            require(
                digest(hex_bytes(ctx["genesis"]["shelley"], 32) + hex_bytes(chain["boot"]["hash"], 32))
                == ctx["resetId"]
                == d["coveredReset"]
                and ctx["systemStartMs"] == int(d["systemStartMs"])
                and ctx["poolId"] == p["pool"]
                and ctx["epoch"] == epoch
                and ctx["pointHash"] == chain["point"]["hash"] == obs["immutableTip"]["hash"]
                and ctx["pointSlot"] == chain["point"]["slot"] == obs["immutableTip"]["slot"]
                and ctx["pointBlock"] == chain["point"]["height"] == obs["immutableTip"]["block"]
                and chain["checkpoint"]["slot"] == int(d["checkpointSlot"])
                and chain["checkpoint"]["hash"] == d["checkpointHash"]
                and ctx["vrfPublicKey"] != p["attestorKey"]
                and chain["anchorHash"] == obs["preprodAnchor"]["block"]["hash"],
                "frozen context differs from authorized event",
            )
            self.ctx, self.obs = ctx, obs


def check(work, frozen, proofs):
    # Snapshot each input once. Digests, preflight and expensive verification
    # consume those exact bytes even if a submitted path changes.
    ctx_path = work / "context.json"
    ctx_path.write_bytes(frozen.context)
    proof_path = work / "proofs.slots"
    proof_path.write_bytes(proofs)
    return native("verify", ctx_path, frozen.pin, proof_path)


def event_fields(p, f, proofs):
    ctx = f.ctx
    return {
        "version": 1,
        "deploymentId": p["deploymentId"],
        "settlementGenesis": p["deployment"]["settlementGenesis"],
        "coveredReset": ctx["resetId"],
        "pool": ctx["poolId"],
        "epoch": str(ctx["epoch"]),
        "firstSlot": str(ctx["firstSlot"]),
        "endExclusive": str(ctx["endExclusive"]),
        "vrfKeyHash": ctx["registeredVrfHash"],
        "contextDigest": f.pin,
        "evidenceDigest": digest(proofs),
        "anchorHash": f.obs["coveredHistory"]["anchorHash"],
        "verifierVersion": 1,
        "attestorKey": p["attestorKey"],
    }


def expected(p, f, proofs, scan):
    require(
        scan["slotsChecked"] == 600 and scan["outcome"] in ("VALID_K_ZERO", "VALID_K_POSITIVE"),
        "native verification incomplete",
    )
    return {**event_fields(p, f, proofs), "result": int(scan["outcome"] == "VALID_K_POSITIVE")}


def confirm(root, p, obs, opens, cutoff):
    s = source_at(root)
    with trusted("canonical covered history, preprod anchor or timely Active acceptance unavailable"):
        require(
            read_file(root / "frozen/source.sha256", 64).decode() == s["sourceDigest"],
            "configured sources changed since freeze",
        )
        require(
            covered.history(s["coveredNode"], s, p, obs["immutableTip"]) == obs["coveredHistory"],
            "covered history changed since freeze",
        )
        idx = Preprod(s["preprodUrl"])
        h = obs["coveredHistory"]["anchorHash"]
        anchor = idx.anchor(h, opens, cutoff, True)
        require(obs["preprodAnchor"] == anchor, "anchored history changed")
        audit = fields(parse(read_file(root / "acceptance.json", 2048)), "seed", "acceptanceTx")
        audit = {
            "acceptanceTx": audit["acceptanceTx"],
            "policyId": applied_policy(p, audit["seed"]),
            "seed": audit["seed"],
        }
        proof = idx.acceptance(audit, p, opens, cutoff, anchor)
        require(
            idx.block(anchor["block"]["height"]) == anchor["block"]
            and idx.block(proof["block"]["height"]) == proof["block"],
            "preprod history changed",
        )
        return {**proof, "seed": audit["seed"], "templateHash": p["templateHash"]}


def openssl(*args, pass_fds=()):
    return command(["openssl", *args], limit=1024, pass_fds=pass_fds)


def verify_signature(work, public, msg, sig):
    (work / "public.der").write_bytes(SPKI_ED25519 + hex_bytes(public, 32))
    (work / "signature").write_bytes(hex_bytes(sig, 64))
    (work / "message").write_bytes(msg)
    code, _ = openssl(
        "pkeyutl",
        "-verify",
        "-pubin",
        "-keyform",
        "DER",
        "-inkey",
        work / "public.der",
        "-sigfile",
        work / "signature",
        "-rawin",
        "-in",
        work / "message",
    )
    if code != 0:
        raise Invalid("Ed25519 certificate signature rejected")


def sign(work, event):
    msg = bytes.fromhex(native("event-bytes", data=encoded(event)))
    with trusted("configured Ed25519 signing key unavailable or unauthorized"):
        # Take a private copy once. Both OpenSSL calls see the same key. Keep
        # secret material on an anonymous Linux fd, including on interruption.
        pem = read_file(os.environ["K0NGO_ATTESTOR_KEY"], 4096, secret=True)
        fd = os.memfd_create("attestor", os.MFD_CLOEXEC)
        with os.fdopen(fd, "wb") as secret:
            secret.write(pem)
            secret.flush()
            key = f"/proc/self/fd/{fd}"
            code, pub = openssl(
                "pkey", "-in", key, "-passin", "pass:", "-pubout", "-outform", "DER", pass_fds=(fd,)
            )
            require(
                code == 0 and pub == SPKI_ED25519 + hex_bytes(event["attestorKey"], 32),
                "wrong signing role or key",
            )
            (work / "message").write_bytes(msg)
            code, sig = openssl(
                "pkeyutl",
                "-sign",
                "-rawin",
                "-inkey",
                key,
                "-passin",
                "pass:",
                "-in",
                work / "message",
                pass_fds=(fd,),
            )
        require(code == 0 and len(sig) == 64, "signing failed")
        verify_signature(work, event["attestorKey"], msg, sig.hex())
        return {"event": event, "signature": sig.hex()}


def certificate_input(work, data, p, f, proofs):
    cert = fields(parse(data), "event", "signature")
    hex_bytes(cert["signature"], 64)
    event = cert["event"]
    msg = bytes.fromhex(native("event-bytes", data=encoded(event)))
    if any(event[k] != value for k, value in event_fields(p, f, proofs).items()):
        raise Invalid("certificate differs from the authorized event or evidence digest")
    verify_signature(work, p["attestorKey"], msg, cert["signature"])
    return event


def match_result(cert_event, scanned_event):
    if cert_event != scanned_event:
        raise Invalid("signed event differs from the verified full scan")


def import_archive(work, path, policy, frozen):
    path = Path(path)
    manifest = parse(read_file(path / "sha256.json", 2048))
    authoritative = {
        "policy.json": encoded(policy),
        "context.json": frozen.context,
        "observation.json": frozen.observation,
        "pins.json": frozen.pins,
    }
    expected_names = set(authoritative) | {"proofs.slots"}
    if type(manifest) is not dict or set(manifest) not in (
        expected_names,
        expected_names | {"certificate.json"},
    ):
        raise Invalid("unexpected archive manifest")
    with os.scandir(path) as members:
        for i, member in enumerate(members):
            if (
                i > len(manifest)
                or member.name not in {*manifest, "sha256.json"}
                or not member.is_file(follow_symlinks=False)
            ):
                raise Invalid("unexpected archive member")
    for name, local in authoritative.items():
        data = read_file(path / name, len(local))
        if data != local or digest(data) != manifest[name]:
            raise Invalid("archive differs from independently selected authority")
    proofs = read_file(path / "proofs.slots", BUNDLE_SIZE)
    if digest(proofs) != manifest["proofs.slots"]:
        raise Invalid("archive evidence digest mismatch")
    cert_event = None
    if "certificate.json" in manifest:
        data = read_file(path / "certificate.json", 8192)
        if digest(data) != manifest["certificate.json"]:
            raise Invalid("archive certificate digest mismatch")
        cert_event = certificate_input(work, data, policy, frozen, proofs)
    result = check(work, frozen, proofs)
    result.update(contextDigest=frozen.pin, evidenceDigest=digest(proofs))
    if cert_event is not None:
        match_result(cert_event, expected(policy, frozen, proofs, result))
        result["certificateSha256"] = manifest["certificate.json"]
    return result


def run(args):
    counts = {
        "freeze": (0,),
        "prove": (2,),
        "verify": (1,),
        "attest": (2,),
        "inspect": (2,),
        "export": (2, 3),
        "import": (1,),
    }
    if not args or len(args) - 1 not in counts.get(args[0], ()):
        raise Invalid(USAGE)
    action, *paths = args
    require("K0NGO_AUTHORITY" in os.environ, "operator authority directory unavailable")
    root = Path(os.environ["K0NGO_AUTHORITY"])
    p, opens, cutoff = policy_at(root)
    if action == "freeze":
        return freeze(root, p, opens, cutoff)
    f = Frozen(root, p)
    with tempfile.TemporaryDirectory(prefix="k0ngo-proof-") as tmp:
        work = Path(tmp)
        if action == "import":
            return import_archive(work, paths[0], p, f)
        if action == "prove":
            (work / "context.json").write_bytes(f.context)
            native("generate", work / "context.json", f.pin, paths[0], work / "generated")
            proofs = read_file(work / "generated", BUNDLE_SIZE)
            create_file(paths[1], proofs)
            return {"bytes": len(proofs), "evidenceDigest": digest(proofs), "contextDigest": f.pin}
        proofs = read_file(paths[0], BUNDLE_SIZE)
        cert_path = (
            paths[1]
            if action == "inspect"
            else paths[2]
            if action == "export" and len(paths) == 3
            else None
        )
        cert_data = None
        if cert_path is not None:
            cert_data = read_file(cert_path, 8192)
            cert_event = certificate_input(work, cert_data, p, f, proofs)
        scan = check(work, f, proofs)
        event = expected(p, f, proofs, scan)
        result = {**scan, "contextDigest": f.pin, "evidenceDigest": event["evidenceDigest"]}
        if cert_data is not None:
            match_result(cert_event, event)
            result["certificateSha256"] = digest(cert_data)
        if action == "attest":
            audit = confirm(root, p, f.obs, opens, cutoff)
            certificate = encoded(sign(work, event))
            records = root / "audits"
            records.mkdir(exist_ok=True)
            path = records / (audit["acceptanceTx"] + ".json")
            try:
                create_file(path, encoded(audit))
            except FileExistsError:
                require(read_file(path, 4096) == encoded(audit), "acceptance audit conflict")
            create_file(paths[1], certificate)
            result["certificateSha256"] = digest(certificate)
        elif action == "export":
            files = {
                "policy.json": encoded(p),
                "context.json": f.context,
                "observation.json": f.observation,
                "pins.json": f.pins,
                "proofs.slots": proofs,
            }
            if cert_data is not None:
                files["certificate.json"] = cert_data
            hashes = {k: digest(v) for k, v in files.items()}
            publish_directory(paths[1], {**files, "sha256.json": encoded(hashes)})
        return result


def stop(*_):
    raise Unavailable("operation cancelled or deadline exceeded")


if __name__ == "__main__":
    os.umask(0o077)
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGALRM):
        signal.signal(sig, stop)
    signal.alarm(30)
    try:
        response, code = run(sys.argv[1:]), 0
    except Invalid as err:
        response, code = {"outcome": "INVALID", "reason": str(err)}, 2
    except Unavailable as err:
        response, code = {"outcome": "INDETERMINATE", "reason": str(err)}, 3
    except (OSError, KeyError, ValueError, TypeError, subprocess.SubprocessError, RecursionError):
        response, code = (
            {"outcome": "INDETERMINATE", "reason": "required local input or tool unavailable"},
            3,
        )
    sys.stdout.buffer.write(encoded(response))
    sys.exit(code)
