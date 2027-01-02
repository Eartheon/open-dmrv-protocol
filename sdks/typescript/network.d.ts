import type { Action, Verb, Envelope, Signer, Context, Wire, Trust, Document } from './index.js';
import type { NetworkWire } from './network-wire.js';
import type { Ack } from './index.js';
export type { NetworkWire } from './network-wire.js';
export const release: '0.3.0';
export type Input<V extends Verb> = {
  provider: string;
  activityId: string;
  subjects: string[];
  callbackUri?: string;
} & ({ transactionId: string; assurance: AssuranceBundle } | { transactionId?: string; assurance?: never }) &
  Wire[`Core_${V}`]['message'];
export type Results = {
  register: Wire['RegistrationResult'][];
  monitor: Wire['EvidenceManifest'];
  report: Wire['Claim'];
  verify: Wire['VerificationResult'];
  attest: Wire['Attestation'];
};
export type WaitOptions = { timeoutMs?: number; signal?: AbortSignal };
export type BoundResults = {
  register: NetworkWire['BoundRegistrationResult'][];
  monitor: NetworkWire['BoundEvidenceManifest'];
  report: NetworkWire['BoundClaim'];
  verify: NetworkWire['BoundVerificationResult'];
  attest: NetworkWire['BoundAttestation'];
};
type Assured<V extends Verb> = Input<V> & { assurance: AssuranceBundle };
export class Submission<V extends Verb, Bound extends boolean = false> {
  constructor(exchange: Exchange, id: string);
  readonly id: string;
  status(): ReturnType<Exchange['status']>;
  result(): (Bound extends true ? BoundResults[V] : Results[V]) | null;
  waitForAcknowledgement(options?: WaitOptions): Promise<Ack>;
  waitForResult(options?: WaitOptions): Promise<Bound extends true ? BoundResults[V] : Results[V]>;
}
export class Client {
  constructor(exchange: Exchange);
  register(input: Assured<'register'>): Submission<'register', true>;
  register(input: Input<'register'>): Submission<'register'>;
  monitor(input: Assured<'monitor'>): Submission<'monitor', true>;
  monitor(input: Input<'monitor'>): Submission<'monitor'>;
  report(input: Assured<'report'>): Submission<'report', true>;
  report(input: Input<'report'>): Submission<'report'>;
  verify(input: Assured<'verify'>): Submission<'verify', true>;
  verify(input: Input<'verify'>): Submission<'verify'>;
  attest(input: Assured<'attest'>): Submission<'attest', true>;
  attest(input: Input<'attest'>): Submission<'attest'>;
}
export type Request<V extends Verb> = Envelope & {
  context: { action: V };
  message: Wire[`Core_${V}`]['message'] & { assurance?: AssuranceBundle };
};
type Extra = { id?: string } & (
  | { revisionOf?: never; supersedes?: never; revisionReason?: never }
  | { revisionOf: string; supersedes: string; revisionReason: string }
);
export class Provider {
  constructor(exchange: Exchange);
  pending<V extends Verb>(action: V): Request<V>[];
  decline(request: Envelope, reason: string): string;
  respondToRegistration(
    request: Request<'register'>,
    results: (Extra &
      Pick<Wire['RegistrationResult'], 'objectId' | 'status'> & {
        reservationRequest?: ReservationRequest;
        reservation?: Reservation;
      })[],
  ): string;
  respondToMonitoring(
    request: Request<'monitor'>,
    result: Extra & Pick<Wire['EvidenceManifest'], 'registration' | 'subjects' | 'temporal' | 'assets' | 'limitations'>,
  ): string;
  respondToReport(
    request: Request<'report'>,
    result: Extra &
      Pick<
        Wire['Claim'],
        'type' | 'subject' | 'temporal' | 'methodologyReference' | 'statement' | 'evidence' | 'limitations'
      >,
  ): string;
  respondToVerification(
    request: Request<'verify'>,
    result: Extra &
      Pick<
        Wire['VerificationResult'],
        'claim' | 'procedure' | 'independentOf' | 'verificationScope' | 'outcome' | 'findings'
      >,
  ): string;
  respondToAttestation(
    request: Request<'attest'>,
    result: Extra & Pick<Wire['Attestation'], 'claim' | 'verificationResult' | 'scope' | 'decision'>,
  ): string;
}
export type AssuranceRecord = NetworkWire['AssuranceRecord'];
export type AssuranceBundle = NetworkWire['AssuranceBundle'];
export type ChainOptions = {
  resolve?: (entry: NetworkWire['BundleEntry']) => AssuranceRecord | undefined;
  status?: (record: AssuranceRecord) => Wire['Status'] | undefined;
  requireActive?: boolean;
};
export function assuranceBundle(
  records: AssuranceRecord[],
  mode?: AssuranceBundle['mode'],
  omit?: string[],
): AssuranceBundle;
export function basis(bundle: AssuranceBundle): string;
export function reference(record: { id: string }): Wire['Reference'];
export function validateChain(
  directory: Directory,
  request: Envelope,
  options?: ChainOptions,
  reply?: Envelope,
): AssuranceRecord[];
export function revisionHistory(
  directory: Directory,
  record: AssuranceRecord,
  resolve?: ChainOptions['resolve'],
): AssuranceRecord[];
export type Job = { id: string; lease: string; packet: Envelope; endpoint: string; original?: Envelope };
export type Transport = { ca?: string | Buffer; cert?: string | Buffer; key?: string | Buffer; token?: string };
export type HttpInput = {
  origin?: string;
  method: string;
  path: string;
  peer?: string;
  body?: Uint8Array;
  contentType?: string;
  idempotencyKey?: string;
};
export type Resources = {
  participation?: (
    record: NetworkWire['Activity'] | NetworkWire['Participation'] | EvidenceRequest,
    peer: string,
  ) => void;
  read?: (assetId: string) => Uint8Array;
  resolve?: (collection: string, id: string, peer: string) => Document | null;
};
export function handle(
  exchange: Exchange,
  input: HttpInput,
  adapters?: Resources,
): { status: number; contentType: string; body: Uint8Array };
export function decode(input: Uint8Array): unknown;
export function httpsCall(
  directory: Directory,
  party: string,
  path: string,
  document?: unknown,
  credentials?: Transport,
  original?: Envelope,
): Promise<{ status: number; body: unknown }>;
export function deliver(exchange: Exchange, credentials: (party: string) => Transport): Promise<MailState | null>;
export type MailState = 'received' | 'queued' | 'sending' | 'waiting' | 'complete' | 'dead';
export function verifyReceipt(directory: Directory, packet: Envelope, receipt: unknown, status: number): Ack;
export class Exchange {
  constructor(store: Store, signer: Signer, assurance?: ChainOptions);
  readonly store: Store;
  receive(packet: Envelope, authenticatedParty: string, receivedUri?: string): Ack;
  enqueue(packet: Envelope): string;
  replace(failedRequestId: string, provider: string): string;
  inbox(): Envelope[];
  consume(id: string): void;
  reply(id: string): Envelope | null;
  status(id: string): { state: MailState; attempts: number; due: number; error: string | null; receipt: Ack | null };
  problems(): { id: string; state: MailState; error: string | null }[];
  retry(id: string): void;
  claim(): Job | null;
  settle(job: Job, status: number, body?: unknown): MailState;
}
export type ReservationRequest = NetworkWire['ReservationRequest'];
export type Reservation = NetworkWire['Reservation'];
export function reserve(
  store: Store,
  request: ReservationRequest,
  authenticatedParty: string,
  signer: Signer,
): Reservation;
export function verifyReservation(directory: Directory, request: ReservationRequest, result: Reservation): Reservation;
export function decline(request: Envelope, reason: string, signer: Signer): Envelope;
export function assertResult(directory: Directory, request: Envelope, reply: Envelope): void;
export type Checkpoint = { seq: number; fingerprint: string };
export class Store {
  constructor(path: string, directory: Directory);
  readonly directory: Directory;
  readonly id: string;
  close(): void;
  audit(checkpoint?: Checkpoint): Checkpoint;
}
export type EvidenceGrant = NetworkWire['EvidenceGrant'];
export type EvidenceRequest = NetworkWire['EvidenceRequest'];
export type Consent = NetworkWire['Consent'];
export function verifyGrant(directory: Directory, grant: EvidenceGrant, request: EvidenceRequest): EvidenceGrant;
export function verifyBytes(grant: EvidenceGrant, bytes: Uint8Array): Uint8Array;
export class Vault {
  constructor(store: Store, signer: Signer);
  register(policy: NetworkWire['AssetPolicy']): void;
  purge(remove: (id: string) => boolean): number;
  consent(record: Consent, authenticatedParty: string): Consent;
  grant(request: EvidenceRequest, authenticatedParty: string): EvidenceGrant;
  redeem(grant: EvidenceGrant, authenticatedParty: string): string;
}
export function check<K extends keyof NetworkWire>(name: K, input: unknown): NetworkWire[K];
export class Network {
  constructor(config: NetworkWire['NetworkConfig'], localId: string);
  readonly domain: string;
  readonly proofDomain: string;
  readonly localId: string;
  readonly requiresReservation: boolean;
  peer(id: string): NetworkWire['Endpoint'];
  coordinator(namespace: string): string;
  certificateParty(fingerprint: string): string;
  endpoint(id: string, action: Action, callbackUri?: string): string;
  context(
    id: string,
    action: Verb,
    activityId: string,
    transactionId: string,
    subjects: string[],
    callbackUri?: string,
  ): Pick<
    Context,
    | 'action'
    | 'domain'
    | 'profile'
    | 'activityId'
    | 'transactionId'
    | 'subjects'
    | 'sender'
    | 'receiver'
    | 'callbackUri'
  >;
  route(packet: Envelope, incoming?: boolean, original?: Envelope): string;
  capabilities(signer: Signer): Wire['Capabilities'];
}
export type Anchor = Trust & { issuer: string; businessDomain: string };
export class Directory {
  constructor(document: NetworkWire['TrustDirectory'], anchor: Anchor, localId: string, minimumSerial: number);
  readonly network: Network;
  readonly serial: number;
  readonly fingerprint: string;
  readonly expiresAt: number;
  live(): void;
  trust(party: string, method: string, role: string | null, created: number, observedAt?: number): Trust;
  record<T extends Document>(doc: T, party: string, role: string, observedAt?: number): T;
  authenticate(packet: Envelope, incoming?: boolean, original?: Envelope): string;
  discover(id: string, document: unknown): NetworkWire['Endpoint'];
  independent(verifier: string, otherParties: string[]): void;
}
