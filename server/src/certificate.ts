import { X509Certificate, createHash, generateKeyPairSync, sign } from "node:crypto";

// Each peer's TLS identity for the sync connector: an Ed25519 key and a self-signed certificate.
// Node can use certificates but not make them, and the API image has no OpenSSL, so this writes
// the one certificate shape needed (X.509 v3, Ed25519, a common name, a validity window) in DER
// by hand. Peers never trust a certificate because of what it says: they pin its SHA-256
// fingerprint at pairing, so its fields only need to be well formed.

const ED25519_OID = [0x06, 0x03, 0x2b, 0x65, 0x70]; // 1.3.101.112
const COMMON_NAME_OID = [0x06, 0x03, 0x55, 0x04, 0x03]; // 2.5.4.3

function encodeLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return [0x80 | bytes.length, ...bytes];
}

const der = (tag: number, ...content: (number[] | Buffer)[]): number[] => {
  const body = content.flatMap((part) => [...part]);
  return [tag, ...encodeLength(body.length), ...body];
};
const sequence = (...parts: number[][]) => der(0x30, ...parts);

// GeneralizedTime, which covers any year (UTCTime stops at 2049).
const time = (date: Date) => der(0x18, Buffer.from(`${date.toISOString().slice(0, 19).replace(/[-:T]/g, "")}Z`, "ascii"));

const name = (commonName: string) =>
  sequence(der(0x31, sequence(COMMON_NAME_OID, der(0x0c, Buffer.from(commonName, "utf8")))));

export interface Identity {
  key: string; // PKCS#8 PEM
  cert: string; // X.509 PEM
  fingerprint: string; // SHA-256 of the certificate's DER, as hex
}

const pem = (label: string, body: Buffer) =>
  `-----BEGIN ${label}-----\n${body.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`;

export function fingerprintOf(certDer: Buffer): string {
  return createHash("sha256").update(certDer).digest("hex");
}

export function createIdentity(commonName: string, years = 50): Identity {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const now = new Date();
  const until = new Date(now);
  until.setUTCFullYear(now.getUTCFullYear() + years);
  const serial = [0x02, 0x10, 0x01, ...Buffer.from(crypto.getRandomValues(new Uint8Array(15)))];
  const algorithm = sequence(ED25519_OID);
  const tbs = sequence(
    der(0xa0, der(0x02, [0x02])), // version 3
    serial,
    algorithm,
    name(commonName),
    sequence(time(new Date(now.getTime() - 60_000)), time(until)),
    name(commonName),
    [...publicKey.export({ type: "spki", format: "der" })],
  );
  const signature = sign(null, Buffer.from(tbs), privateKey);
  const certDer = Buffer.from(sequence(tbs, algorithm, der(0x03, [0x00], signature)));
  // Parsing it back proves the encoding is valid before it is ever used.
  const parsed = new X509Certificate(certDer);
  if (!parsed.verify(publicKey)) throw new Error("The new sync certificate doesn't verify");
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    cert: pem("CERTIFICATE", certDer),
    fingerprint: fingerprintOf(certDer),
  };
}
