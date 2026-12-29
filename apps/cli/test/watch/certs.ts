// Certificates for the TLS tests (M12.08), made here and now: an authority of the test's own and
// certificates that it signs, also wrong ones. Node can sign but writes no certificate, so the few
// DER pieces are put together by hand. Nothing of it is stored.

import { generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";

/** The name the tests give their relay. `.test` is reserved and resolves nowhere. */
export const RELAY_NAME = "relay.taskville.test";

function der(tag: number, ...parts: Uint8Array[]): Buffer {
  const body = Buffer.concat(parts);
  const n = body.length;
  const length = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}
const sequence = (...parts: Uint8Array[]) => der(0x30, ...parts);
const oid = (hex: string) => der(0x06, Buffer.from(hex, "hex"));
const yes = der(0x01, Buffer.from([0xff]));
const SIGNED_WITH = sequence(oid("2a8648ce3d040302"));
const named = (name: string) =>
  sequence(der(0x31, sequence(oid("550403"), der(0x0c, Buffer.from(name)))));
/** `YYMMDDHHMMSSZ`, which holds until 2049. */
const time = (at: Date) =>
  der(0x17, Buffer.from(`${at.toISOString().replace(/\D/g, "").slice(2, 14)}Z`));
const extension = (id: string, value: Buffer, critical = false) =>
  sequence(oid(id), ...(critical ? [yes] : []), der(0x04, value));
const newKeys = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const YEAR_MS = 365 * 24 * 60 * 60 * 1_000;

export interface Pair {
  cert: string;
  key: string;
}

function certificate(options: {
  subject: string;
  issuer: string;
  publicKey: KeyObject;
  signer: KeyObject;
  from: Date;
  to: Date;
  extensions: Buffer[];
}): string {
  const { subject, issuer, publicKey, signer, from, to, extensions } = options;
  const signed = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])),
    SIGNED_WITH,
    named(issuer),
    sequence(time(from), time(to)),
    named(subject),
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, sequence(...extensions)),
  );
  const signature = der(0x03, Buffer.from([0]), sign("sha256", signed, signer));
  const lines = sequence(signed, SIGNED_WITH, signature)
    .toString("base64")
    .match(/.{1,64}/g) as string[];
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
}

export function authority(name = "Synthetic test authority") {
  const own = newKeys();
  const now = Date.now();
  const cert = certificate({
    subject: name,
    issuer: name,
    publicKey: own.publicKey,
    signer: own.privateKey,
    from: new Date(now - YEAR_MS),
    to: new Date(now + YEAR_MS),
    extensions: [extension("551d13", sequence(yes), true)],
  });
  return {
    cert,
    /** A server's certificate for `host`, good from a year ago for two years unless told. */
    issue(host: string, when: { from?: Date; to?: Date } = {}): Pair {
      const keys = newKeys();
      return {
        key: keys.privateKey.export({ type: "pkcs8", format: "pem" }) as string,
        cert: certificate({
          subject: host,
          issuer: name,
          publicKey: keys.publicKey,
          signer: own.privateKey,
          from: when.from ?? new Date(now - YEAR_MS),
          to: when.to ?? new Date(now + YEAR_MS),
          extensions: [
            extension("551d13", sequence(), true),
            extension("551d11", sequence(der(0x82, Buffer.from(host)))),
          ],
        }),
      };
    },
  };
}
