# FastAPI ↔ Express callback trial

Run from the repository root with Node 24, npm, pnpm, Python 3.12 and uv:

```sh
pnpm install --frozen-lockfile
npm ci --prefix examples/callbacks --ignore-scripts
pnpm callbacks
```

From the extracted protocol ZIP, install the matching SDK tarball in the extraction root and the wheel in an active Python environment. Then run:

```sh
npm ci --prefix examples/callbacks --ignore-scripts
python -m pip install -r examples/callbacks/requirements.txt
python examples/callbacks/trial.py
```

[trial.py](trial.py) creates a temporary CA, signed directory and two participant homes with separate SQLite stores, signing keys and TLS credentials. Each party submits two synthetic `core` verification requests to the other organisation:

1. Omit the override. The first authorised URL receives the callback on `/v1/reviews`.
2. Select the second URL on a separate HTTPS port at `/project-42/on_verify`. It uses the same participant certificate and mailbox.

The trial checks all four decisions and both signed receipts per exchange, prints the actual callback URLs and removes the temporary homes. The scripted outcome is `unable_to_verify`: there is no underlying evidence. Use the federation workspace for manual decisions and assurance history.

## Adapting the example

- [FastAPI](fastapi_peer.py) maps a verified TLS leaf to the directory party using a Uvicorn-specific `H11Protocol` adapter. Recheck that integration if changing ASGI servers or Uvicorn versions. The worker runs blocking delivery in a separate thread.
- [Express](express_peer.mjs) creates each listener with mutual TLS and passes the original URL and raw bytes to the SDK. Mount this handler before JSON parsing or path rewriting. `submit()` and `worker()` show the client and provider APIs.
- Both examples use the listener's configured origin and authenticated socket identity. When terminating TLS at a gateway, enforce equivalent identity, exact path, header and body checks across the trusted boundary. Consult the protocol's **Callback routing** section for directory and pin rules.
- For a persistent deployment, keep the store open and run ingress and the delivery worker independently. Replace the two-request stop condition, temporary credentials and synthetic decision policy. A successful `202` acknowledges durable receipt. The eventual `on_verify` is a separate signed POST, acknowledged with `200`.
