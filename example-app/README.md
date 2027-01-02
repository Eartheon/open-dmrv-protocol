# Open dMRV · local ONCM pilot

Run one fictional project from farmer permission through a signed attestation. The default workspace is **Delta Projects**, the project implementor. Switch between the participants to see exactly what each received, check evidence and dispatch each callback yourself.

**Use synthetic data only.** Anyone with local access can operate all identities. Participants share a machine and a public-key directory. This is a demonstration of the [proposed period-report profile](../oncm-pilot.md), with illustrative methods and simulated accreditation. It does not issue credits.

## Start

Use Node.js 24 and pnpm 11.1.2. Clone the complete repository: this app uses the adjacent [Node SDK](../sdks/typescript/README.md) and [v0.1.0 contract](../protocol/v0.1.0/README.md). From `example-app/`:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open <http://127.0.0.1:3000>. The launcher binds IPv4 explicitly. If `localhost` resolves to IPv6 it may reach another app. For the compiled version run `pnpm build` followed by `pnpm start`. Use one launcher at a time; Ctrl+C stops it. Port 3000 and loopback ports 3420–3436 must be free.

No database setup or account is required. The default parcel preview uses local GeoJSON. For a basemap, enter a browser-safe `pk.` token under **Mapbox settings** or set `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN` in `.env.local` before starting or building. Mapbox requests use the external map service. All boundaries are fictional.

## Walkthrough

On the [homepage](http://127.0.0.1:3000/), choose **Agriculture → Carbon Markets → Start a project**. Digital Twins remains a preview. The Open dMRV wordmark returns to this page.

**[Projects](http://127.0.0.1:3000/projects)** always opens a list, even for an empty workspace. Switch profiles with **Active workspace**. Delta sees the projects it created. Other participants see projects once they receive a request, grouped by project and monitoring period. Open a row to review the local copy or respond in that profile. A participant's “Response sent” describes their own handoff, while Delta tracks the overall project.

1. **Define the project.** Enter a name, leave the two preselected parcels and 2025 dates, and choose one or more profiles. For a first run try SOC and AWD. The default year requires 24 satellite readings. The crediting window accommodates subsequent reports.
2. **Discover participants.** Compare the CCTS-inspired and voluntary directories. Assign Terra Fieldworks to monitoring, Delta to reporting and South Assurance to verification. Alternatively, assign both monitoring and reporting to the same organisation. The programme designates the attesting authority.
3. **Check eligibility** before saving a draft. Review the parcel and profile findings. Resolve any issues by editing the plan, or explicitly ask for review. Request permission, open the named farmer's inbox, review the parcel, tick the declaration and sign. Repeat for each farmer.
4. **Register.** Send `/register`, open the registry, review roles, permissions and eligibility, select **Accept**, enter a reason and sign `/on_register`. An ACK confirms delivery. Only full acceptance allows monitoring. After each callback the interface returns to Delta. If a task is in-house, Delta's own inbox opens directly.
5. **Monitor.** Send `/monitor` and open the monitor. Choose **Generate scenario CSV** or upload the sample and select **Replay period & check CSV**. Inspect field rows and dated cloud masks. Resolve every Must fix, confirm and send `/on_monitor`. This collects signed source records. Inspect the field station and laboratory workspaces under **Activity**.
6. **Report.** Request reporting. Choose **Retrieve & check evidence** to obtain a short-lived grant and reproduce the register. Inspect the results, optionally adjust individual claimed amounts, confirm and send `/on_report`. Each profile produces its own signed claim. Do not add overlapping outcomes.
7. **Verify.** In Delta, review the report, sign its exact version and send `/verify`. Open the verifier, retrieve evidence, enter findings and choose a decision. A trial qualification could read “Synthetic lab and satellite inputs; no independent field visit.” Qualifications become visible with the public proof. Sign `/on_verify`.
8. **Attest.** A qualified approval enables `/attest`. Open the authority, recheck the evidence, review the verified amounts and exceptions and send `/on_attest`. Open **Check public proof** to recompute the fingerprint, entry count, Merkle root and authority signature with Web Crypto. The key comes from the local authority. The check does not establish external trust or validate the science.

**Activity** summarises incoming records. **Report** presents the ten ICN-inspired sections, version history and Print / PDF. **Protocol** shows that participant's signed exchanges, ACKs and access grants. **JSON** expands signed objects for inspection, copying or download. **Projects** reopens a saved period. After attestation, select **Open the next monitoring period** to retain the project ID and link the previous report.

### v0.2 pilot exercises

The application uses the 0.1.0 envelope. Run all participants from the same checkout. Use fictional records and files, including for the upload exercises.

1. **Define the calendar.** Under **Project lifetime & crediting window**, keep the crediting window inside the project lifetime. Choose a monitoring period within that window. Add optional crop cycles, each with a sowing and harvest date. They apply to the entire group of parcels and shape the synthetic vegetation curve. Start a fresh calendar for the next period. The teaching methods aggregate observations across the monitoring period.
2. **Choose the clock.** Real time uses India Standard Time and closes after the end date has elapsed. For a walkthrough select **Simulation** and advance the date in the monitor's inbox. The selected day represents the end of that day. Replay dates never change the system clock or proof timestamps. The signed manifest, report, verification and attestation include closure metadata.
3. **Exercise permission.** A farmer can decline before registration. After granting permission, reopen the period as that farmer and select **Withdraw my permission** to stop a still-open period. The entire period ends, including outstanding work. Subsequent evidence requests check consent. Historical records and any files already shared remain available to their holders.
4. **Collect in batches.** Download a template and upload only the rows observed to date. Sample dates often default to the period end; adjust them for earlier drafts. **Save draft** persists a local snapshot with a version number. Reopen the monitor's inbox to resume. Select **Append the next CSV** to combine batches with matching headers or upload a replacement. The current CSV and attachments are the submission. Final QC checks the complete period.
5. **Choose evidence.** Select the built-in simulation or **Upload parcel summaries · JSON** at planning time. In upload mode download **Sample JSON** in the monitor's inbox. Each parcel needs one summary per calendar month. Supply the clipped polygon, product ID, provider, UTC acquisition time, local observation date, processing reference, cloud percentage and NDVI. This is an offline, synthetic provider exercise. Attach up to four optional PDF, JPEG or PNG files (512 KiB each) with parcel, source and date. Their original bytes stay with the monitor. Reviewers fetch and check them individually using short-lived grants. File header checks cannot establish authorship or scientific validity. Use only safe fixtures.
6. **Check overlap.** Register SOC for Kaveri North (`field-042`) at Bharat. Start another project with Kaveri West (`survey-142`) at Canopy, with the same full year and SOC plus ARR. The alternate survey intersects Kaveri North. Screening flags SOC before consent. Try **Edit application** or request review explicitly. Canopy cannot accept the conflicting scope. To offer ARR alone, choose **Accept selected scope**, clear SOC and sign the reason. Confirm the reduced scope as Delta, obtain fresh permissions and return it to Canopy for approval. Check **Protocol** for signed overlap responses.
7. **Review multiple claims.** Choose SOC and BIO. In a qualified review, accept SOC and mark BIO **Insufficient evidence**. Add findings and dispatch the callback. The verifier retains both assessments; the authority endorses only SOC. With no accepted claims, reject the period or request corrections.
8. **Change status.** After attestation, return to the authority's workspace. **Change public status** allows suspension, reinstatement, revocation and manual expiry. Provide a public reason. Refresh the public proof to verify the status signature separately from the frozen attestation. Revocation and expiry are final. Historical attestations without a status index display as unavailable.

### Registry administration and review

Switch to either registry under **Projects** and expand **Eligibility policy**. Bharat defaults to 10 ha and 12 months, Canopy to 5 ha and 3 months. Both fictional programmes initially permit retrospective periods and multiple profiles. Try a six-month period to see the difference. Change approved methods, verifiers, thresholds or other settings and sign a new policy with a public reason. The internal area threshold recommends review only in the registry workspace. Every decision uses the current signed public policy. Earlier signed registrations keep their policy version.

Try **Keep under review** for a signed interim notice, then reopen the same inbox to decide. **Request changes** lets Delta revise the plan. **Reject** closes an application, even if preliminary checks passed. Delta can request reconsideration from that registry with reasons. Revision links preserve earlier plans, decisions and signatures. A registry can suspend, reinstate, revoke or manually expire its approved registration under **Change public status**. Inactive registrations block further work.

After updating the code, restart all participants together. Delta can reissue a pending older registration with the new profile. The original request stays in its journal. Use [the combined schema and profile guide](../protocol/profiles/oncm-registration/README.md) for integration.

### Synthetic scenarios

New plans pin `synthetic/2`. Choose a scenario and a seed (1–999999) in the monitoring inbox. Use **Generate scenario CSV** or **Replace CSV with scenario** to apply changes to the field file. The controls preserve existing uploads until you explicitly replace them. For signed records the simulator marks a CSV `generated` only when its bytes match the selected fixture. Other uploads are `supplied` synthetic data. Real-time periods also use synthetic evidence.

| Scenario | What to check |
| --- | --- |
| Seasonal growth | Compare the monthly vegetation index and simulated rainfall. Repeat a seed to reproduce observations. |
| Monsoon | Cloud cover of 80% or more excludes a capture from NDVI statistics. Each parcel needs at least one clear reading. |
| Missing acquisition | The first monthly slot is unavailable. Coverage blocks signing. |
| Missing field or laboratory result | A required row is absent. Try SOC for a missing lab result. |
| Observation outside the parcel | A point falls outside the registered polygon. |
| Conflicting measurements | Two different values at the same point and date require correction. |
| Repeated observation | QC warns and counts the observation once. |
| Reprocessed satellite product | Inspect the new product ID and its predecessor in the manifest. |

Use the built-in satellite provider for all eight scenarios. For the JSON importer, the uploaded series controls cloud cover and product identifiers. After a blocking exercise, return to **Seasonal growth**, regenerate the CSV and repeat the check. A fresh submission receives new identifiers, timestamps and signatures. The [provider interface](pilot/providers.ts) and [pilot rules](../oncm-pilot.md#synthetic-evidence-and-assurance) describe the trust boundary.

### Field observations

Use the generated template for the current plan. UTF-8, comma-delimited, one row per reading, no quoted or multiline fields, maximum 250 KiB and 1,500 data rows:

```csv
parcel,profile,parameter,value,unit,date,latitude,longitude,support
field-042,SOC,baseline,1.1,%,2025-12-31,10.772050,79.082175,lab
```

This row alone is incomplete. Fill `value` using a decimal point. Keep the prescribed units and support labels (`file`, `lab`, `photo`, `none`). Optional blanks are omitted. Dates must be within the selected period, and points within the parcel polygon. The support labels are fixtures; optional attachments supplement them. The register hashes the final CSV bytes. Reusing the identical CSV in a different project is blocked; choose the correct project or generate observations for a different scope.

### Recovery exercises

- Request changes at **Reporting** to revise claims or **Monitoring** to replace observations. Choose **Add finding** and assign a corrective action (CAR) or clarification (CL) to a claim, with severity, due date and instructions. The assigned participant responds in the signed revision. The developer signs the new report. On reassessment close each item or request changes again and reopen it. Review the history in report section 07. Observations and forward actions are advisory; forward actions appear in the next linked period.
- Reject a period to see a final negative review. The authority cannot attest it.
- Stop and restart after a request. Reopen the period to return to the pending handoff. If delivery failed, refresh and retry the saved packet. A delivered duplicate returns the same ACK.

## Local architecture

Visit <http://127.0.0.1:3420/.well-known/open-dmrv> to inspect Delta's signed version and receiving capabilities. Every organisation advertises the `oncm-pilot` profile. For a new signed record, open `/status/{encoded-id}` on its issuer's port. Corrections leave the earlier record available and mark its status `superseded`. Historical 0.0.1 records stay in the local journals; they are not converted or added to the new index. Finish pending 0.0.1 exchanges before upgrading.

`scripts/dev.mjs` launches 17 independent Node services plus Next.js. The interface sends allowlisted operations to `/api/pilot`. Participants exchange protocol messages directly over HTTP, including self-assigned tasks. Each participant builds its project list from its own database. The three evidence services respond synchronously during monitoring. The five core callbacks remain manual.

| Ports | Workspaces |
| --- | --- |
| 3420 | Delta Projects |
| 3421–3423 | Meena Ravi, Ravi Kumar, Lakshmi Devi |
| 3424–3425 | Bharat Climate Register, Canopy Standard |
| 3426–3428 | Terra Fieldworks, Orbit Surveys, Grove Analytics |
| 3429–3431 | South Assurance, Cedar Validation, Deccan Verification |
| 3432–3433 | Department of Climate Action, Canopy Programme Council |
| 3434–3436 | Cauvery Field Station, Delta Soils Laboratory, Sky Survey Archive |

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

The integration test launches 17 processes on ports 14320–14336 in temporary storage. It covers both registries, all nine profiles, custody and signature failures, corrective actions, duplicate submissions, overlapping surveys, restarts and a second period. It removes its temporary workspaces on completion.
