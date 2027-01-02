import type { Wire } from './wire.js';
export type { Wire } from './wire.js';
export type Verb = 'register' | 'monitor' | 'report' | 'verify' | 'attest';
export type Action = Verb | `on_${Verb}`;
export type Document = Record<string, unknown>;
export type Party = { partyId: string; agentId: string; role: string };
export type Options = { domain: string; verificationMethod: string; purpose?: string; challenge?: string };
export type Signer = Options & { privateKey: string };
export type Trust = Options & { publicKey: string };
export type Proof = {
  proofValue: string;
  proofPurpose: string;
  verificationMethod: string;
  domain: string;
  created: string;
  type: string;
  cryptosuite: string;
  challenge?: string;
};
export type Context = {
  domain: string;
  action: Action;
  transactionId: string;
  activityId: string;
  subjects: string[];
  sender: Party;
  receiver: Party;
  profile: 'core' | 'oncm-pilot' | 'oncm-registration' | 'assurance-v1';
  messageId: string;
  timestamp: string;
  version: string;
  protocol: string;
  callbackUri?: string;
  correlationId?: string;
};
export type Envelope = { context: Context; message: Document; proof: Proof };
export type Ack = {
  ack: { status: 'ACK' };
  messageId: string;
  receiver: string;
  digest: string;
  receivedAt: string;
  proof: Proof;
};
export const version: '0.1.0';
export const mediaType: string;
export const actions: readonly Action[];
export class ProtocolError extends Error {
  code: string;
  pointer: string;
  constructor(code: string, message: string, pointer?: string);
}
export function keypair(): { privateKey: string; publicKey: string; publicKeyJwk: JsonWebKey };
export function canonicalize(value: unknown): string;
export function digest(value: unknown): string;
export function hash(value: string | Uint8Array): Buffer;
export function validate<N extends keyof Wire>(name: N, value: unknown): Wire[N];
export function validate<T>(name: string, value: T): T;
export function acknowledge(packet: Envelope, signer: Signer): Ack;
export function validateEnvelope(value: unknown, action?: Action): Envelope;
export function verifyEnvelope(value: unknown, trust: Trust, action?: Action): Envelope;
export function assertReply(request: Envelope, reply: Envelope): Envelope;
export function sign<T extends Document>(doc: T, options: Signer): T & { proof: Proof };
export function verify(doc: Document, options: Trust): boolean;
export function envelope(
  context: Pick<Context, 'domain' | 'action' | 'transactionId' | 'activityId' | 'subjects' | 'sender' | 'receiver'> &
    Partial<Context>,
  message: Document,
  signer: Signer,
): Envelope;
export function callback(request: Envelope, message: Document, signer: Signer): Envelope;
export function send(
  endpoint: string,
  packet: Envelope,
  trust: Trust,
  options?: { token?: string; allowLoopback?: boolean; timeoutMs?: number },
): Promise<Ack>;
