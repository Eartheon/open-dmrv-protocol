# Test federation on a private LAN

This lab exercises the `core` network binding using synthetic data, independent processes, durable mailboxes and manual decisions. Use a spare private network. Keep the Next.js pilot and its loopback controls off the LAN.

## 1. Plan addresses and test locally

Use three laptops and four services. For convenience the registry laptop also hosts a **separate** land coordinator. Give it a fourth machine when testing independent administration. Substitute actual reserved IPv4 addresses or internal DNS names in a copy of `examples/federation/lan.json` **before** issuing certificates.

| Laptop | Party | Incoming TCP | Why |
|---|---|---|---|
| A · 192.168.50.11 | implementer | 8443 | Signed callbacks |
| B · 192.168.50.12 | registry | 8443 | Applications |
| B · 192.168.50.12 | land | 8444 | Atomic reservations |
| C · 192.168.50.13 | assurance | 8443 | Independent verification |

Reserve addresses in DHCP. Disable client isolation on the test SSID. Synchronise clocks to within one minute. Allow inbound TCP only from the test devices on those ports, private firewall profile only. Do not forward ports on the router. Prefer dedicated OS users and an encrypted local volume; restrict `.dmrv-lab` to its owner, including on Windows. Never share the database or private home via a network drive.

From the source root, use Node 24, pnpm 11.1.2, Python 3.12 and uv. Install on each computer before isolating the LAN:

```powershell
pnpm install --frozen-lockfile
uv sync --locked --project sdks/python
pnpm federation
```

The last command is an optional one-machine smoke test. It creates temporary keys and databases, uses random HTTPS ports, sends a request while a registry is offline, advances the scheduled retry, tests conflicting applications and verifies signed callbacks. It should end with `Mutual TLS: ... passed.` It requires no firewall exposure. If using the extracted distribution instead, install the matching wheel and npm tarball in the ZIP's extraction directory. Use the activated environment's `python` in place of `uv run --locked --project sdks/python python`, and `python examples/federation/trial.py` for the smoke test.

## 2. Enrol participants

Run the corresponding line locally on each laptop. These commands create **two different private keys** per participant. `init` refuses to overwrite existing files.

```powershell
# A
uv run --locked --project sdks/python python examples/federation/provision.py init .dmrv-lab/implementer implementer
# B
uv run --locked --project sdks/python python examples/federation/provision.py init .dmrv-lab/registry registry
uv run --locked --project sdks/python python examples/federation/provision.py init .dmrv-lab/land land
# C
uv run --locked --project sdks/python python examples/federation/provision.py init .dmrv-lab/assurance assurance
```

Send **only** each `.dmrv-lab/<party>/<party>.json` enrollment file to the lab administrator over an authenticated channel. Confirm its SHA-256 fingerprint with its owner separately, e.g. `Get-FileHash .dmrv-lab/implementer/implementer.json`. The administrator reviews the identities, addresses, organisation boundaries and mandates, then collects the four files in `.dmrv-lab/requests/`. A CSR proves possession of the TLS key; organisational authority must be established separately.

On the issuing machine only, save the edited LAN configuration as `.dmrv-lab/network.json`. Give a new lab its own `proofDomain`. Run:

```powershell
uv run --locked --project sdks/python python examples/federation/provision.py issue .dmrv-lab/admin .dmrv-lab/network.json .dmrv-lab/requests 1
```

Keep `admin/ca.key` and `admin/authority.key` offline. Copy **only the contents of `admin/public-1/`** into `.dmrv-lab/public-1/` on every laptop, including the issuing laptop if it hosts a participant. Compare the three printed hashes for `ca.pem`, `anchor.json` and `directory.json` using `Get-FileHash` over a separate trusted channel. The lab uses a dedicated CA file per connection. No global trust-store changes or disabled certificate validation are needed.

## 3. Start services and verify connectivity

Leave one terminal running per service. The number after `public-1` is the minimum trusted directory serial. `serve` starts an HTTPS listener and a delivery worker. The worker retries queued packets; it never chooses the business result.

```powershell
# A
node examples/federation/node.mjs .dmrv-lab/implementer .dmrv-lab/public-1 1 serve
# B, separate terminals
uv run --locked --project sdks/python python examples/federation/participant.py .dmrv-lab/registry .dmrv-lab/public-1 1 serve
uv run --locked --project sdks/python python examples/federation/participant.py .dmrv-lab/land .dmrv-lab/public-1 1 serve
# C
uv run --locked --project sdks/python python examples/federation/participant.py .dmrv-lab/assurance .dmrv-lab/public-1 1 serve
```

Wait for `ready`. In separate terminals, confirm discovery **in both directions**:

```powershell
# A
Test-NetConnection 192.168.50.12 -Port 8443
node examples/federation/node.mjs .dmrv-lab/implementer .dmrv-lab/public-1 1 discover registry
node examples/federation/node.mjs .dmrv-lab/implementer .dmrv-lab/public-1 1 discover assurance
# B
uv run --locked --project sdks/python python examples/federation/participant.py .dmrv-lab/registry .dmrv-lab/public-1 1 discover implementer
```

The SDKs verify the CA, hostname or IP SAN, pinned leaf fingerprint, signed capabilities, party, origin, roles through the directory, and advertised actions. For an independent REST check on A use curl with a PEM-capable TLS backend (e.g. OpenSSL curl):

```sh
curl --fail-with-body --proto '=https' --max-time 15 --cacert .dmrv-lab/public-1/ca.pem --cert .dmrv-lab/public-1/implementer.pem --key .dmrv-lab/implementer/tls.key https://192.168.50.12:8443/.well-known/open-dmrv
```

Expect HTTP 200 with `partyId: registry`. curl checks TLS only; verify the JSON signature separately. A connection **without** the client certificate must fail in this lab, including on discovery. Never use `-k`. If the Windows curl backend lacks PEM support, use the SDK checks above.

## 4. Exchange an application

Run these commands one by one. Copy the **request** `context.messageId`, including `urn:uuid:`, into `REQUEST_ID`. The operator commands access only the participant's own local SQLite file.

```powershell
# A: submit a synthetic 2027 SOC request
node examples/federation/node.mjs .dmrv-lab/implementer .dmrv-lab/public-1 1 register registry opaque-42
# B: inspect, then explicitly decide
uv run --locked --project sdks/python python examples/federation/participant.py .dmrv-lab/registry .dmrv-lab/public-1 1 inbox
uv run --locked --project sdks/python python examples/federation/participant.py .dmrv-lab/registry .dmrv-lab/public-1 1 approve REQUEST_ID
# A: inspect the response
node examples/federation/node.mjs .dmrv-lab/implementer .dmrv-lab/public-1 1 inbox
uv run --locked --project sdks/python python examples/federation/participant.py .dmrv-lab/implementer .dmrv-lab/public-1 1 status REQUEST_ID
```

Before approval, expect `waiting` and a signed ACK. After approval, expect `complete` and `on_register` with matching `correlationId`, a signed `RegistrationResult` and a coordinator reservation. A second **new** application for the same alias, scope and dates must fail approval. The lab's `approve` checks scope and conflicts only. Supply real programme checks independently.

## 5. Exercise failure and recovery

* **Verifier refusal:** on A run the Python operator command with home `.dmrv-lab/implementer` and `verify assurance`. This sends a deliberately unresolved synthetic claim. On C use home `.dmrv-lab/assurance`, `inbox`, then `decline REQUEST_ID "Claim unavailable"`. A should see a signed `on_verify` failure. `replace REQUEST_ID OTHER_PARTY` is available after a failed callback if an alternative provider is enrolled. Reassess disclosure permissions first.
* **Outage:** stop B's registry with Ctrl+C, submit `opaque-43`, check `status REQUEST_ID` on A for retry attempts, then restart B with the same home. Expect a single inbox item. Disconnect A before B approves, reconnect and check callback recovery. `problems` lists dead or overdue deliveries; `retry REQUEST_ID` requeues a dead packet while fresh. Reconcile expired items with the peer before issuing a new request.
* **Competing registries:** add `second` and `alternate` from the full network example, give them unique HTTPS origins, enrol each and reissue the directory for all machines. Submit identical parcel aliases to different registries, approve both, and check exactly one succeeds. Use the same `land` coordinator and a fresh alias. `pnpm federation` runs this scenario locally.
* **Troubleshooting:** timeouts usually mean wrong subnet, firewall, proxy or client isolation; check both directions. A SAN error means the configured host differs from the certificate. A directory error may indicate expiry, mismatched files or rollback. Fix the configuration and reissue certificates; never lower the stored minimum serial.
* **Renewal and cleanup:** directories expire after 24 hours, TLS leaves after two days and the lab CA after 30 days. Stop all participants, repeat `issue` with the same admin directory and a higher serial, redistribute and verify the new public bundle, then restart with that serial. Finish outstanding exchanges before renewing the lab. Preserve homes for recovery. At teardown stop services, remove temporary firewall exceptions and securely retire lab keys and synthetic data under your retention policy.
