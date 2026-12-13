"""Bounded local files, typed public values and calls to the pinned native tool."""

from decimal import Decimal
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent
BINARY = HERE / "build" / "praos"
BUNDLE_SIZE = 40 + 600 * 88
PREPROD_GENESIS = "162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86"
SHELLEY_MS = 1655769600000
MAX_INT = 2**63 - 1


class Invalid(ValueError):
    """Submitted public evidence or certificate is invalid."""


class Unavailable(Exception):
    """A configured authority or operation could not establish the fact."""


def require(condition, reason):
    if not condition:
        raise Unavailable(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_file(path, limit, *, secret=False):
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as f:
        st = os.fstat(f.fileno())
        require(stat.S_ISREG(st.st_mode), "local input is not a regular file")
        require(not secret or (st.st_uid == os.getuid() and st.st_mode & 0o077 == 0),
                "key file requires owner-only permissions")
        if st.st_size > limit:
            raise Invalid("input exceeds byte limit")
        data = f.read(limit + 1)
        if len(data) > limit:
            raise Invalid("input exceeds byte limit")
        return data


def unique(pairs):
    obj = {}
    for k, v in pairs:
        if k in obj:
            raise Invalid("duplicate JSON field")
        obj[k] = v
    return obj


def canonical_integer(token):
    if token == "-0":
        raise Invalid("noncanonical integer")
    return int(token)


def reject_fraction(_):
    raise Invalid("expected an integer token")


def parse(data, *, exact_fractions=False, integers_only=False):
    try:
        return json.loads(
            data.decode("utf-8"),
            object_pairs_hook=unique,
            parse_int=canonical_integer,
            parse_float=reject_fraction if integers_only else (Decimal if exact_fractions else float),
            parse_constant=lambda _: fail_json(),
        )
    except (ValueError, RecursionError) as err:
        raise Invalid("invalid JSON") from err


def fail_json():
    raise Invalid("non-finite JSON number")


def encoded(obj):
    return (json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()


def fields(obj, *keys):
    if type(obj) is not dict or obj.keys() != set(keys):
        raise Invalid("missing or unexpected fields")
    return obj


def hex_bytes(value, size):
    if type(value) is not str or len(value) != size * 2 or not re.fullmatch("[0-9a-f]+", value):
        raise Invalid("noncanonical hex field")
    return bytes.fromhex(value)


def uint(value, maximum=MAX_INT):
    if type(value) is not int or not 0 <= value <= maximum:
        raise Invalid("unsigned integer outside supported bounds")
    return value


def decimal(value):
    if type(value) is not str or not re.fullmatch("0|[1-9][0-9]{0,18}", value):
        raise Invalid("noncanonical decimal string")
    return uint(int(value))


def create_file(path, data):
    """Publish complete bytes exactly once, including with concurrent writers."""
    path = Path(path)
    with tempfile.NamedTemporaryFile(dir=path.parent) as f:
        f.write(data)
        f.flush()
        os.link(f.name, path)


def tool_environment():
    """Local executables need tool discovery. All protocol inputs are explicit."""
    return {"PATH": os.environ.get("PATH", os.defpath)}


def command(args, *, data=None, limit=16384, cwd=None, pass_fds=()):
    # Only bounded, public results leave the child. A key/parser/provider error
    # may contain credentials or an authenticated URL, so discard raw stderr.
    with tempfile.TemporaryFile() as source:
        if data is not None:
            source.write(data)
            source.seek(0)
        with subprocess.Popen(
            args,
            cwd=cwd,
            env=tool_environment(),
            stdin=source,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            pass_fds=pass_fds,
        ) as proc:
            try:
                result = proc.stdout.read(limit + 1)
                require(len(result) <= limit, "command output exceeded limit")
                code = proc.wait(timeout=10)
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
    return code, result


def native(name, *args, data=None):
    code, output = command([BINARY, name, *args], data=data)
    if code == 2:
        raise Invalid("native " + name + " rejected the input")
    require(code == 0, "native " + name + " unavailable")
    return parse(output) if output else None
