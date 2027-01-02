import type { Action, Verb, Envelope, Signer, Context, Wire, Trust, Document } from './index.js';
import type { NetworkWire } from './network-wire.js';
import type { Ack } from './index.js';
export type { NetworkWire } from './network-wire.js';
export const release: '0.3.0';
export type Job = { id: string; lease: string; packet: Envelope; endpoint: string };
export type Transport = { ca?: string | Buffer; cert?: string | Buffer; key?: string | Buffer; token?: string };
export type HttpInput = {
  method: string;
  path: string;
  peer?: string;
  body?: Uint8Array;
  contentType?: string;
  idempotencyKey?: string;
};
export type Resources = {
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
): Promise<{ status: number; body: unknown }>;
export function deliver(exchange: Exchange, credentials: (party: string) => Transport): Promise<MailState | null>;
export type MailState = 'received' | 'queued' | 'sending' | 'waiting' | 'complete' | 'dead';
export function verifyReceipt(directory: Directory, packet: Envelope, receipt: unknown, status: number): Ack;
export class Exchange {
  constructor(store: Store, signer: Signer);
  readonly store: Store;
  receive(packet: Envelope, authenticatedParty: string): Ack;
  enqueue(packet: Envelope): string;
  replace(failedRequestId: string, provider: string): string;
  inbox(): Envelope[];
  consume(id: string): void;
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
  endpoint(id: string, action: Action): string;
  context(
    id: string,
    action: Verb,
    activityId: string,
    transactionId: string,
    subjects: string[],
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
  route(packet: Envelope, incoming?: boolean): string;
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
  authenticate(packet: Envelope, incoming?: boolean): string;
  discover(id: string, document: unknown): NetworkWire['Endpoint'];
  independent(verifier: string, otherParties: string[]): void;
}
