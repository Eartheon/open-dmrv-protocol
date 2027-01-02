"""Private lab PKI. Keep the CA and directory authority offline between renewals."""

import argparse
import ipaddress
import json
import os
import re
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlsplit

import open_dmrv as sdk
from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives import serialization as ser
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
from open_dmrv.network import Directory, Network, now


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with os.fdopen(
        os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb"
    ) as out:
        out.write(data if isinstance(data, bytes) else sdk.canonicalize(data))


def name(value):
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, value)])


def make_key(path):
    key = ec.generate_private_key(ec.SECP256R1())
    write(
        path,
        key.private_bytes(
            ser.Encoding.PEM, ser.PrivateFormat.PKCS8, ser.NoEncryption()
        ),
    )
    return key


def load(path):
    return ser.load_pem_private_key(path.read_bytes(), password=None)


def certificate(subject, issuer, key, days, ca):
    at = datetime.now(UTC)
    return (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key)
        .serial_number(x509.random_serial_number())
        .not_valid_before(at - timedelta(minutes=2))
        .not_valid_after(at + timedelta(days=days))
        .add_extension(
            x509.BasicConstraints(ca=ca, path_length=0 if ca else None), critical=True
        )
        .add_extension(
            x509.KeyUsage(True, False, False, False, False, ca, ca, False, False),
            critical=True,
        )
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key), critical=False)
    )


def init(home, party):
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,48}", party):
        raise ValueError("Lab party IDs must be lowercase slugs")
    key = make_key(home / "tls.key")
    signing = make_key(home / "signing.key")
    csr = (
        x509.CertificateSigningRequestBuilder()
        .subject_name(name(party))
        .sign(key, hashes.SHA256())
    )
    write(home / "party", party.encode())
    write(
        home / f"{party}.json",
        {
            "partyId": party,
            "csr": csr.public_bytes(ser.Encoding.PEM).decode(),
            "publicKey": signing.public_key()
            .public_bytes(ser.Encoding.PEM, ser.PublicFormat.SubjectPublicKeyInfo)
            .decode(),
        },
    )


def issue(admin, config, requests, serial):
    """Use only reviewed enrollment files transferred over a trusted channel."""
    Network(config, config["participants"][0]["partyId"])
    output = admin / f"public-{serial}"
    if serial < 1 or output.exists():
        raise ValueError("Choose a fresh increasing positive serial")
    if not (admin / "ca.key").exists():
        root = make_key(admin / "ca.key")
        make_key(admin / "authority.key")
        label = name("Open dMRV isolated LAN")
        ca = certificate(label, label, root.public_key(), 30, True).sign(
            root, hashes.SHA256()
        )
        write(admin / "ca.pem", ca.public_bytes(ser.Encoding.PEM))
    root = load(admin / "ca.key")
    signing = load(admin / "authority.key")
    ca = x509.load_pem_x509_certificate((admin / "ca.pem").read_bytes())
    if ca.not_valid_after_utc <= datetime.now(UTC) + timedelta(days=2):
        raise ValueError("Renew the lab CA before issuing certificates")
    issuer = "lan-authority"
    method = "urn:dmrv:lan:directory:authority#1"
    anchor = {
        "issuer": issuer,
        "domain": config["proofDomain"],
        "businessDomain": config["domain"],
        "verificationMethod": method,
        "publicKey": signing.public_key()
        .public_bytes(ser.Encoding.PEM, ser.PublicFormat.SubjectPublicKeyInfo)
        .decode(),
    }
    keys = []
    issued = now()
    for member in config["participants"]:
        party = member["partyId"]
        if not re.fullmatch(r"[a-z][a-z0-9-]{0,48}", party):
            raise ValueError("Invalid lab party ID")
        enrollment = json.loads((requests / f"{party}.json").read_bytes())
        if "proposal" in enrollment:
            proposal = enrollment["proposal"]
            if proposal["baseUrl"] != member["baseUrl"] or set(
                proposal["roles"]
            ) != set(member["roles"]):
                raise ValueError(f"Check requested roles and origin for {party}")
        csr = x509.load_pem_x509_csr(enrollment["csr"].encode())
        if (
            enrollment["partyId"] != party
            or not csr.is_signature_valid
            or csr.subject != name(party)
        ):
            raise ValueError("Check participant CSR")
        host = urlsplit(member["baseUrl"]).hostname
        try:
            san = x509.IPAddress(ipaddress.ip_address(host))
        except ValueError:
            san = x509.DNSName(host)
        leaf = (
            certificate(name(party), ca.subject, csr.public_key(), 2, False)
            .add_extension(x509.SubjectAlternativeName([san]), critical=False)
            .add_extension(
                x509.AuthorityKeyIdentifier.from_issuer_public_key(root.public_key()),
                critical=False,
            )
            .add_extension(
                x509.ExtendedKeyUsage(
                    [ExtendedKeyUsageOID.SERVER_AUTH, ExtendedKeyUsageOID.CLIENT_AUTH]
                ),
                critical=False,
            )
            .sign(root, hashes.SHA256())
        )
        member["tlsFingerprint"] = "sha256:" + leaf.fingerprint(hashes.SHA256()).hex()
        write(output / f"{party}.pem", leaf.public_bytes(ser.Encoding.PEM))
        keys.append(
            {
                "partyId": party,
                "verificationMethod": f"urn:dmrv:lan:{party}#1",
                "publicKey": enrollment["publicKey"],
                "roles": member["roles"],
                "mandateId": f"urn:dmrv:mandate:{party}",
                "validFrom": issued - 60000,
                "validUntil": issued + 86400000,
            }
        )
    doc = sdk.sign(
        {
            "type": "TrustDirectory",
            "issuer": issuer,
            "serial": serial,
            "issuedAt": issued,
            "expiresAt": issued + 86400000,
            "config": config,
            "keys": keys,
        },
        domain=anchor["domain"],
        verification_method=method,
        private_key=(admin / "authority.key").read_text(),
    )
    Directory(doc, python_anchor(anchor), keys[0]["partyId"], serial)
    write(output / "directory.json", doc)
    write(output / "ca.pem", ca.public_bytes(ser.Encoding.PEM))
    write(output / "anchor.json", anchor)
    write(
        output / "workspace.json",
        {
            "directory": doc,
            "anchor": anchor,
            "ca": (output / "ca.pem").read_text(),
            "certificates": {
                k["partyId"]: (output / f"{k['partyId']}.pem").read_text() for k in keys
            },
        },
    )
    for file in ("anchor.json", "ca.pem", "directory.json", "workspace.json"):
        print(file, sha256((output / file).read_bytes()).hexdigest())


def python_anchor(anchor):
    return {
        "issuer": anchor["issuer"],
        "domain": anchor["domain"],
        "business_domain": anchor["businessDomain"],
        "verification_method": anchor["verificationMethod"],
        "public_key": anchor["publicKey"],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    cmd = parser.add_subparsers(dest="cmd", required=True)
    participant = cmd.add_parser("init")
    participant.add_argument("home", type=Path)
    participant.add_argument("party")
    ca = cmd.add_parser("issue")
    ca.add_argument("admin", type=Path)
    ca.add_argument("config", type=Path)
    ca.add_argument("requests", type=Path)
    ca.add_argument("serial", type=int)
    args = parser.parse_args()
    if args.cmd == "init":
        init(args.home, args.party)
    else:
        issue(
            args.admin, json.loads(args.config.read_bytes()), args.requests, args.serial
        )
