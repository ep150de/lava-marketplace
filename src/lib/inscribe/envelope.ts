import { Buffer } from "buffer";

/**
 * Ord inscription envelope builder.
 *
 * Format: OP_FALSE OP_IF "ord" <fields...> OP_ENDIF
 *
 * Fields are tag/value pairs:
 *   3  parent    binary inscription ID (repeatable)
 *   5  metadata  CBOR (may be split across 520-byte pushes)
 *   11 delegate  binary inscription ID
 *
 * Inscription IDs are the 32-byte txid (reversed) followed by the 4-byte
 * little-endian index with trailing zero bytes omitted.
 */

export interface InscriptionEnvelopeFields {
  /** Target inscription whose content this one serves */
  delegateInscriptionId?: string;
  /** Parent inscriptions (each parent must be spent in the inscribe tx) */
  parentInscriptionIds?: string[];
  /** CBOR-encodable metadata (object, string, number, boolean, null, array) */
  metadata?: unknown;
}

/** Serialize an inscription ID ("<txid>i<index>") per ord's encoding. */
export function encodeInscriptionId(id: string): Buffer {
  const match = id.trim().match(/^([0-9a-fA-F]{64})i(\d+)$/);
  if (!match) throw new Error(`Invalid inscription ID: ${id}`);

  const txid = Buffer.from(match[1], "hex").reverse();
  const index = parseInt(match[2], 10);
  if (!Number.isSafeInteger(index) || index < 0 || index > 0xffffffff) {
    throw new Error(`Inscription index out of range: ${id}`);
  }

  const indexBytes = Buffer.alloc(4);
  indexBytes.writeUInt32LE(index, 0);
  let len = 4;
  while (len > 0 && indexBytes[len - 1] === 0) len--;

  return Buffer.concat([txid, indexBytes.subarray(0, len)]);
}

/** Minimal CBOR encoder (canonical head, definite lengths). */
export function encodeCbor(value: unknown): Buffer {
  if (value === null || value === undefined) return Buffer.from([0xf6]);
  if (typeof value === "boolean") return Buffer.from([value ? 0xf5 : 0xf4]);
  if (typeof value === "number") {
    if (Number.isInteger(value)) {
      return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
    }
    const buf = Buffer.alloc(9);
    buf[0] = 0xfb;
    buf.writeDoubleBE(value, 1);
    return buf;
  }
  if (typeof value === "string") {
    const utf8 = Buffer.from(value, "utf8");
    return Buffer.concat([cborHead(3, utf8.length), utf8]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([cborHead(4, value.length), ...value.map(encodeCbor)]);
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    return Buffer.concat([
      cborHead(5, entries.length),
      ...entries.flatMap(([k, v]) => [encodeCbor(k), encodeCbor(v)]),
    ]);
  }
  throw new Error(`Unsupported CBOR value: ${typeof value}`);
}

function cborHead(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) {
    const b = Buffer.alloc(3);
    b[0] = (major << 5) | 25;
    b.writeUInt16BE(n, 1);
    return b;
  }
  if (n < 0x100000000) {
    const b = Buffer.alloc(5);
    b[0] = (major << 5) | 26;
    b.writeUInt32BE(n, 1);
    return b;
  }
  const b = Buffer.alloc(9);
  b[0] = (major << 5) | 27;
  b.writeBigUInt64BE(BigInt(n), 1);
  return b;
}

/** Bitcoin script data push. */
function push(data: Buffer): Buffer {
  if (data.length === 0) return Buffer.from([0x00]);
  if (data.length <= 0x4b) return Buffer.concat([Buffer.from([data.length]), data]);
  if (data.length <= 0xff) return Buffer.concat([Buffer.from([0x4c, data.length]), data]);
  if (data.length <= 0xffff) {
    const len = Buffer.alloc(2);
    len.writeUInt16LE(data.length, 0);
    return Buffer.concat([Buffer.from([0x4d]), len, data]);
  }
  const len = Buffer.alloc(4);
  len.writeUInt32LE(data.length, 0);
  return Buffer.concat([Buffer.from([0x4e]), len, data]);
}

const OP_FALSE = 0x00;
const OP_IF = 0x63;
const OP_ENDIF = 0x68;

/** Build the inscription envelope script. */
export function buildInscriptionEnvelope(fields: InscriptionEnvelopeFields): Buffer {
  if (
    !fields.delegateInscriptionId &&
    (fields.parentInscriptionIds ?? []).length === 0 &&
    fields.metadata === undefined
  ) {
    throw new Error("Envelope needs at least one field");
  }

  const chunks: Buffer[] = [
    Buffer.from([OP_FALSE, OP_IF]),
    push(Buffer.from("ord", "utf8")),
  ];

  if (fields.delegateInscriptionId) {
    chunks.push(push(Buffer.from([11])), push(encodeInscriptionId(fields.delegateInscriptionId)));
  }
  for (const parent of fields.parentInscriptionIds ?? []) {
    chunks.push(push(Buffer.from([3])), push(encodeInscriptionId(parent)));
  }
  if (fields.metadata !== undefined) {
    const cbor = encodeCbor(fields.metadata);
    for (let i = 0; i < cbor.length; i += 520) {
      chunks.push(push(Buffer.from([5])), push(cbor.subarray(i, i + 520)));
    }
  }

  chunks.push(Buffer.from([OP_ENDIF]));
  return Buffer.concat(chunks);
}
