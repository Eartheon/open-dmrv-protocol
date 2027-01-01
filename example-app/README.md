# Open dMRV · local ONCM pilot

Run one fictional project from farmer permission through a signed attestation. The default workspace is **Delta Projects**, the project implementor. Switch between the participants to see exactly what each received, check evidence and dispatch each callback yourself.

**Use synthetic data only.** Anyone with local access can operate all identities. Participants share a machine and a public-key directory. This is a demonstration of the [proposed period-report profile](../oncm-pilot.md), with illustrative methods and simulated accreditation. It does not issue credits.

## Start

Use Node.js 24 and pnpm 11.1.2. Clone the complete repository: this app uses the adjacent [Node SDK](../sdks/typescript/README.md) and [v0.1.0 contract](../protocol/v0.1.0/README.md). From `example-app/`:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open <http://localhost:3000>. For the compiled version run `pnpm build` followed by `pnpm start`. Use one launcher at a time; Ctrl+C stops it. Port 3000 and loopback ports 3420–3433 must be free.

No database setup or account is required. The default parcel preview uses local GeoJSON. For a basemap, enter a browser-safe `pk.` token under **Mapbox settings** or set `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN` in `.env.local` before starting or building. Mapbox requests use the external map service. All boundaries are fictional.

## Walkthrough

On the [homepage](http://localhost:3000/), choose **Agriculture → Carbon Markets → Start a project**. Digital Twins remains a preview. The Open dMRV wordmark returns to this page.

**[Projects](http://localhost:3000/projects)** always opens a list, even for an empty workspace. Switch profiles with **Active organisation**. Delta sees the projects it created. Other participants see projects once they receive a request, grouped by project and monitoring period. Open a row to review the local copy or respond in that profile. A participant's “Response sent” describes their own handoff, while Delta tracks the overall project.

1. **Define the project.** Enter a name, leave the two preselected parcels and 2025 dates, and choose one or more profiles. For a first run try SOC and AWD. The default year requires 24 satellite readings. The crediting window accommodates subsequent reports.
2. **Discover participants.** Compare the CCTS-inspired and voluntary directories. Assign Terra Fieldworks to monitoring, Delta to reporting and South Assurance to verification. Alternatively, assign both monitoring and reporting to the same organisation. The programme designates the attesting authority.
3. **Save the plan.** Request permission, open the named farmer's inbox, review the parcel, tick the declaration and sign. Repeat for each farmer. This is a prerequisite to the five core actions.
4. **Register.** Send `/register`, open the registry, review roles and permissions, and sign `/on_register`. An ACK confirms receipt. The project advances only after the corresponding callback. After each callback the interface returns to Delta. If a task is in-house, Delta's own inbox opens directly.
5. **Monitor.** Send `/monitor` and open the monitor. Download **Sample CSV**, upload it unchanged and select **Replay period & check CSV**. Inspect field rows and dated cloud masks. Resolve every Must fix, confirm and send `/on_monitor`. For a negative test upload the blank template first.
6. **Report.** Request reporting. Choose **Retrieve & check evidence** to obtain a short-lived grant and reproduce the register. Inspect the results, optionally adjust individual claimed amounts, confirm and send `/on_report`. Each profile produces its own signed claim. Do not add overlapping outcomes.
7. **Verify.** In Delta, review the report, sign its exact version and send `/verify`. Open the verifier, retrieve evidence, enter findings and choose a decision. A trial qualification could read “Synthetic lab and satellite inputs; no independent field visit.” Qualifications become visible with the public proof. Sign `/on_verify`.
8. **Attest.** A qualified approval enables `/attest`. Open the authority, recheck the evidence, review the verified amounts and exceptions and send `/on_attest`. Open **Check public proof** to recompute the fingerprint, entry count, Merkle root and authority signature with Web Crypto. The key comes from the local authority. The check does not establish external trust or validate the science.

**Activity** summarises incoming records. **Report** presents the ten ICN-inspired sections, version history and Print / PDF. **Protocol** shows that participant's signed exchanges, ACKs and access grants. **JSON** expands signed objects for inspection, copying or download. **Projects** reopens a saved period. After attestation, select **Open the next monitoring period** to retain the project ID and link the previous report.

### Field observations

Use the generated template for the current plan. UTF-8, comma-delimited, one row per reading, no quoted or multiline fields, maximum 250 KiB and 1,500 data rows:

```csv
parcel,profile,parameter,value,unit,date,latitude,longitude,support
field-042,SOC,baseline,1.1,%,2025-12-31,10.772050,79.082175,lab
```

This row alone is incomplete. Fill `value` using a decimal point. Keep the prescribed units and support labels (`file`, `lab`, `photo`, `none`). Optional blanks are omitted. Dates must be within the selected period, and points within the simulated parcel radius. The letter codes and support labels are fixtures; no real laboratory or photo verification occurs. The register hashes exact file bytes. Reusing the identical CSV in a different project is blocked; choose the correct project or generate observations for a different scope.

### Recovery exercises

- Request changes at **Reporting** to revise quantities while retaining the manifest, or **Monitoring** to replace the observation snapshot. Prior entries receive withdrawal records. Review the resulting versions under Report history. The developer signs again on resubmission.
- Reject a period to see a final negative review. The authority cannot attest it.
- Stop and restart after a request. Reopen the period to return to the pending handoff. If delivery failed, refresh and retry the saved packet. A delivered duplicate returns the same ACK.

## Local architecture

Visit <http://127.0.0.1:3420/.well-known/open-dmrv> to inspect Delta's signed version and receiving capabilities. Every organisation advertises the `oncm-pilot` profile. For a new signed record, open `/status/{encoded-id}` on its issuer's port. Corrections leave the earlier record available and mark its status `superseded`. Historical 0.0.1 records stay in the local journals; they are not converted or added to the new index. Finish pending 0.0.1 exchanges before upgrading.

`scripts/dev.mjs` launches 14 independent Node services plus Next.js. The interface sends allowlisted operations to `/api/pilot`. Participants exchange protocol messages directly over HTTP, including self-assigned tasks. Each participant builds its project list from its own database and stores its own inbox, signed responses and journal. Requests include a synthetic period snapshot; the monitor retains the source CSV. No PostgreSQL connection, import, migration or automatic callback worker runs.

| Ports | Workspaces |
| --- | --- |
| 3420 | Delta Projects |
| 3421–3423 | Meena Ravi, Ravi Kumar, Lakshmi Devi |
| 3424–3425 | Bharat Climate Register, Canopy Standard |
| 3426–3428 | Terra Fieldworks, Orbit Surveys, Grove Analytics |
| 3429–3431 | South Assurance, Cedar Validation, Deccan Verification |
| 3432–3433 | Department of Climate Action, Canopy Programme Council |

Persistent files live in `runtime/pilot/<participant>/workspace.sqlite` and `identity.json`, plus public keys in `runtime/pilot/*.pub`. Keep private keys local. Back up the entire directory with the launcher stopped. For a fresh pilot set `PILOT_HOME` to a new directory in the launching shell. Set `PILOT_PORT` in that same shell to change the first participant port. Old PostgreSQL data and local demo files are outside this workspace. Legacy `/assets/` URLs return 410.

This loopback sandbox assumes trusted local users. Keep it off public networks. A real deployment needs participant authentication, managed key custody, confidentiality and disclosure policies, independently validated methods, real evidence systems and accreditation governance. See the [profile and open decisions](../oncm-pilot.md).

## Checks

```sh
pnpm test
pnpm test:integration
pnpm typecheck
pnpm build
pnpm audit --prod
```

The integration test launches 14 real processes on ports 14320–14333 in temporary storage. It covers both registries, all nine profiles, signature and digest failures, corrections, rejection, duplicate submissions, restarts and a second period. It removes its temporary workspaces on completion.
