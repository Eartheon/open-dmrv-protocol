"""Build distributable artifacts, then run both clients outside the source tree."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "sdks/typescript/package.json").read_bytes())["version"]
CONTRACT = ROOT / "protocol" / f"v{VERSION}"
CORE = ROOT / "protocol/v0.1.0"
OUT = ROOT / "dist" / VERSION
OUT.mkdir(exist_ok=True, parents=True)


def run(command, *args, cwd=ROOT):
    binary = shutil.which(command)
    if binary is None:
        raise RuntimeError(f"Required command missing: {command}")
    subprocess.run([binary, *args], cwd=cwd, check=True)


with tempfile.TemporaryDirectory() as temp:
    work = Path(temp)
    run(
        "npm",
        "pack",
        "--ignore-scripts",
        "--pack-destination",
        work,
        cwd=ROOT / "sdks/typescript",
    )
    run("uv", "build", "--wheel", "--out-dir", work, ROOT / "sdks/python")
    (tarball,) = work.glob("*.tgz")
    (wheel,) = work.glob("*.whl")
    bundle = work / f"open-dmrv-protocol-{VERSION}.zip"
    with zipfile.ZipFile(bundle, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.write(ROOT / "LICENSE", "LICENSE")
        for file in ["README.md", "openapi.json", "schema.json", "errors.json"]:
            archive.write(CONTRACT / file, f"v{VERSION}/{file}")
            archive.write(CORE / file, f"v0.1.0/{file}")
        for file in ["network.example.json", "store.sql", "LAN.md", "WORKSPACE.md"]:
            archive.write(CONTRACT / file, f"v{VERSION}/{file}")
        for file in sorted((ROOT / "examples/federation").iterdir()):
            if file.suffix in {".py", ".mjs", ".js", ".html", ".css"} or file.name in {
                "lan.json",
                "workspace-lan.json",
            }:
                archive.write(file, f"examples/federation/{file.name}")
        for name in (
            "README.md",
            "package.json",
            "package-lock.json",
            "requirements.txt",
            "trial.py",
            "fastapi_peer.py",
            "express_peer.mjs",
        ):
            relative = f"examples/callbacks/{name}"
            archive.write(ROOT / relative, relative)
        archive.write(
            ROOT / "protocol/profiles/assurance/README.md",
            "profiles/assurance/README.md",
        )
        profile = "profiles/oncm-registration"
        for file in ["README.md", "openapi.json", "schema.json"]:
            archive.write(ROOT / "protocol" / profile / file, f"{profile}/{file}")
        for file in sorted((CORE / "examples").iterdir()):
            if file.suffix in {".json", ".csv"}:
                archive.write(file, f"v0.1.0/examples/{file.name}")

    # Use only the shipped files and public example keys; no repository imports.
    with zipfile.ZipFile(bundle) as archive:
        if any(
            b"-----BEGIN PRIVATE KEY-----" in archive.read(name)
            for name in archive.namelist()
        ):
            raise ValueError("Unexpected private key material in protocol archive")
        archive.extractall(work)
    (work / "package.json").write_text('{"private":true}', encoding="utf-8")
    run(
        "npm",
        "install",
        "--no-audit",
        "--no-fund",
        "--ignore-scripts",
        tarball,
        cwd=work,
    )
    run(
        "node",
        "--input-type=module",
        "-e",
        """
        import {verifyEnvelope,version} from '@open-dmrv/sdk';
        import {Network,release} from '@open-dmrv/sdk/network';
        import {readFileSync} from 'node:fs';
        new Network(JSON.parse(readFileSync(`v${release}/network.example.json`)),'registry');
        const load=name=>JSON.parse(readFileSync(`v0.1.0/examples/${name}.json`));
        const {context}=verifyEnvelope(load('on_verify'),load('trust').verify,'on_verify');
        if(context.version!==version)throw Error('Package version mismatch');
        """,
        cwd=work,
    )
    run("uv", "venv", "--python", sys.executable, work / "env", cwd=work)
    python = work / "env" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    run("uv", "pip", "install", "--python", python, wheel, cwd=work)
    run(
        str(python),
        "-I",
        "-c",
        """
import json
from pathlib import Path
import open_dmrv as sdk
from open_dmrv.network import Network, RELEASE
Network(json.loads(Path(f'v{RELEASE}/network.example.json').read_bytes()),'registry')
def load(name):
    return json.loads(Path(f'v0.1.0/examples/{name}.json').read_bytes())
t=load('trust')['verify']
trust=dict(public_key=t['publicKey'],verification_method=t['verificationMethod'],domain=t['domain'])
packet=sdk.verify_envelope(load('on_verify'),trust,'on_verify')
assert packet['context']['version']==sdk.VERSION
""",
        cwd=work,
    )
    run(str(python), "examples/federation/trial.py", cwd=work)
    run(str(python), "examples/federation/full_trial.py", cwd=work)
    run(
        "npm",
        "ci",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        cwd=work / "examples/callbacks",
    )
    run(
        "uv",
        "pip",
        "install",
        "--python",
        python,
        "-r",
        "examples/callbacks/requirements.txt",
        cwd=work,
    )
    run(str(python), "examples/callbacks/trial.py", cwd=work)
    hashes = []
    for source in [bundle, tarball, wheel]:
        shutil.copyfile(source, OUT / source.name)
        hashes.append(
            f"{hashlib.sha256(source.read_bytes()).hexdigest()}  {source.name}"
        )
    (OUT / "SHA256SUMS").write_text(
        "\n".join(hashes) + "\n", encoding="utf-8", newline="\n"
    )
    print(f"Validated both installations. Files: {OUT}")
