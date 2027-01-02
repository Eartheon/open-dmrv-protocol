# Operate an Open dMRV participant

The federation lab demonstrates a complete [assurance-v1](../profiles/assurance/README.md) exchange. Use fictional identities and synthetic data on a private network. It calculates one mean temperature per activity and window, with one synthetic reading per month per parcel. The separate agricultural sandbox contains the nine methodology simulations, maps, CSV exercises and multi-claim reports. The lab does not issue credits.

## Try it on one computer

From the repository root, use Node 24, Python 3.12, uv and pnpm. Run `pnpm install --frozen-lockfile` and `pnpm workspace:demo`. From the extracted distribution, install the Python wheel and Node tarball in the environment and run `python examples/federation/lab.py` instead. Pass `--port 8900` to the script to change the first local UI port. The launcher generates a temporary CA and directories, starts nine separate services, and prints a private browser link per operator. **Open each full link including the fragment in its own tab.** Start with `implementer`. Never share operator links. Ctrl+C ends the exercise and deletes its temporary data.

Use **Refresh** when another participant has acted. Each browser talks only to its own loopback listener. Each service owns a SQLite file and separate TLS and signing keys. Peer exchanges require mutual TLS, pinned certificates and signed messages. Durably queued messages are delivered automatically. Every business decision requires an operator action.

In the implementer's submission form, **Callback URL** lists the routes approved in the signed directory. For verification, try `/projects/review/on_verify` instead of `/on_verify`. Inspect the signed URL on both sides in **Protocol inspector**. Replacement after refusal keeps the original choice. For a private LAN, add [callbackEndpoints](README.md#callback-routing) to the requesting party before directory issuance. The built-in workspace serves paths on its own origin. Additional origins require separately deployed listeners connected to the same participant mailbox; see the [two-origin example](../../examples/callbacks/README.md).

| Operator | Steps |
|---|---|
| implementer | In **Network**, check signed capabilities. In **Projects**, create an activity with `alpha,beta`, choose the farmer for each alias, review the inclusive dates and sign. |
| farmer | In **Permissions**, inspect the activity. Sign participation for the assigned parcels. Participation lasts 12 hours. If transmission fails use **Resend signatures**. |
| implementer / registry | Prepare registration, select `registry` and send. In the registry **Inbox**, check the records and review the decision. Acceptance reserves the scope with `land`; inspect its **Reservations**. Try `alternate` for a second overlapping application. A signed service refusal allows replacement; a completed rejection ends this exercise. |
| implementer / field | Send monitoring. The `field` operator chooses an initial temperature and dispatches the signed manifest. The underlying JSON files stay in `field`'s private store. |
| implementer / reporter / farmer | Send reporting to `reporter` (Node) or `field` (Python). The reporter selects **Request evidence access**. The farmer reviews and grants each file separately for one hour. Return to the reporter and dispatch the result. Each read requires a fresh single-use capability. |
| implementer / assurance / farmer | Inspect the claim and digest, explicitly sign the declaration and send verification. `assurance` requests its own evidence access; grant it in the farmer workspace. Review and dispatch the verification. The service recalculates the mean and preserves a synthetic-data qualification. |
| implementer / authority | Send attestation. `authority` reviews the chain and endorses with qualifications or declines. Refresh the project and inspect its nine signed records for two parcels. |

**Protocol inspector** distinguishes the request's 202 ACK, a separate signed callback and its 200 ACK. It rechecks proofs and correlation using the current directory. **Mark reviewed** keeps the stored callback. **Health & recovery** shows dead and overdue deliveries, credentials and audit events. Reconcile IDs with the other operator before retrying the original bytes. Export the audit checkpoint independently. Missing permission blocks access; grant it and retry the decision. If participation is withdrawn, subsequent decisions fail. Revoke existing file grants separately. A withdrawal cannot recall disclosed data.

## Independent devices

Use the [LAN prerequisites and CA precautions](LAN.md). Copy [workspace-lan.json](../../examples/federation/workspace-lan.json) to an administrator-controlled location and substitute reachable, unique HTTPS origins. The sample groups services across `.11` (implementor, farmer, monitor and reporter), `.12` (registries and coordinator) and `.13` (verifier and attester). Assign distinct operating-system accounts or devices to independent organisations. Keep hosts' clocks synchronised. Restrict inbound firewall access to the designated peer ports.

1. On **each** device start a separate process and private home for each local participant. Example from the repository root:

   ```sh
   uv run --locked --project sdks/python python examples/federation/workspace.py .dmrv-lab/implementer --port 8787
   ```

   Use a different UI port for each process on a device. For `reporter` and `assurance`, add `--engine node` with the Node SDK installed. The operator UI, calculation and evidence adapters run in Python. The Node engine serves mutual TLS, authenticates and persists incoming messages, checks the chain, signs business results and delivers callbacks. It supports `report`, `verify` and `attest` providers. The Python engine supports every role.
2. Open the printed link, enter the configured **party ID**, exact HTTPS origin and approved roles. Generate keys locally and transfer only the downloaded public enrollment file to the administrator. Verify its SHA-256 fingerprint independently. Check the organisation, signing key, requested mandates, CSR and origin. Never transfer a participant's home or private keys.
3. The administrator puts the reviewed `<party>.json` files in a separate enrollment directory. From the root with the reviewed configuration:

   ```sh
   uv run --locked --project sdks/python python examples/federation/provision.py issue .dmrv-lab/admin .dmrv-lab/workspace-lan.json .dmrv-lab/enroll 1
   ```

   Send `.dmrv-lab/admin/public-1/workspace.json` to each operator and confirm the printed SHA-256 over a separate authenticated channel. Keep the CA and directory authority private keys offline.
4. Each operator imports that file and independently supplied fingerprint. Verify discovery before sending a project. Restart with the original home, engine and port to resume. To install serial 2, issue the next snapshot and restart with `--serial 2` to prompt for import. Coordinate renewal across services before the 24-hour directory expires. Retain historical directories for audit. Changing the trust anchor requires a separately governed re-enrollment.

The loopback session token grants local operator authority until restart. Protect the host, terminal, browser profile and private files. The example has no multi-user login, gateway rate limits, automated backup, archival evidence deletion or production key manager. Its in-memory views read the local mailbox and suit small trials. Use the [network operating rules](README.md) and independent security and governance review before deployment.

## Repeatable verification

`pnpm federation:full` drives these same local operator endpoints in separate processes and checks both receipts per action, a refused registry and replacement, a monitor outage and implementor restart, missing and revoked access, regrant, mismatched declaration digest, participation withdrawal and the final qualified decision. `pnpm federation` runs the separate core conflict and authentication exercise. `pnpm package` repeats both against clean SDK installations. These automated checks use loopback HTTPS on one machine. Physical LAN acceptance is a separate trial.
