import { Buffer } from "buffer";
import * as bitcoin from "bitcoinjs-lib";
import { BLOCKSTREAM_API, MEMPOOL_API } from "@/utils/constants";

/**
 * Parent/child provenance read directly from Bitcoin transactions.
 *
 * ordinals.com is behind a Cloudflare challenge and sends no CORS headers, so
 * browser fetches to it fail. The reveal transaction is public chain data and
 * mempool.space is CORS-friendly, so we parse the inscription envelope
 * ourselves: the parent tag (3) values are exactly what ord indexes.
 *
 * The envelope can be embedded after a signature check inside a tapscript and
 * several envelopes can share one witness item, so we scan for the
 * OP_FALSE OP_IF "ord" marker and parse fields the way ord does (a one-byte
 * push of a known tag starts a new field; other pushes are chunks of the
 * current field).
 */

const MARKER = Buffer.from([0x00, 0x63, 0x03, 0x6f, 0x72, 0x64]); // OP_FALSE OP_IF PUSH3 "ord"

/** Tags ord recognizes; a 1-byte push of one of these starts a new field. */
const KNOWN_TAGS = new Set([
  0, 1, 2, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 22, 23, 25, 27, 29,
]);

const TX_CACHE = new Map<string, Promise<bitcoin.Transaction>>();
const PARENT_CACHE = new Map<string, Promise<string[]>>();

/** Max concurrent mempool.space requests. */
const MAX_CONCURRENT = 4;
let active = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  active++;
  try {
    return await fn();
  } finally {
    active--;
    const next = waiting.shift();
    if (next) next();
  }
}

async function fetchHex(url: string): Promise<string> {
  let lastStatus = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (res.ok) return res.text();
    lastStatus = res.status;
    // Retry rate limits and transient server errors with backoff.
    if (res.status !== 429 && res.status < 500) break;
    await new Promise((resolve) => setTimeout(resolve, 750 * (attempt + 1)));
  }
  throw new Error(`HTTP ${lastStatus}`);
}

async function fetchTransaction(txid: string): Promise<bitcoin.Transaction> {
  const cached = TX_CACHE.get(txid);
  if (cached) return cached;

  const promise = withSlot(async () => {
    let hex: string;
    try {
      hex = await fetchHex(`${MEMPOOL_API}/tx/${txid}/hex`);
    } catch {
      hex = await fetchHex(`${BLOCKSTREAM_API}/tx/${txid}/hex`);
    }
    return bitcoin.Transaction.fromHex(hex);
  });

  TX_CACHE.set(txid, promise);
  promise.catch(() => TX_CACHE.delete(txid));
  return promise;
}

/** Read data pushes from a script until OP_ENDIF or a non-push opcode. */
function readPushes(script: Buffer, start: number): Buffer[] | null {
  const pushes: Buffer[] = [];
  let p = start;
  while (p < script.length) {
    const op = script[p++];
    if (op === 0x68) return pushes; // OP_ENDIF
    if (op === 0x00) {
      pushes.push(Buffer.alloc(0));
      continue;
    }
    if (op >= 0x01 && op <= 0x4b) {
      if (p + op > script.length) return null;
      pushes.push(script.subarray(p, p + op));
      p += op;
      continue;
    }
    if (op === 0x4c && p + 1 <= script.length) {
      const len = script[p++];
      pushes.push(script.subarray(p, p + len));
      p += len;
      continue;
    }
    if (op === 0x4d && p + 2 <= script.length) {
      const len = script.readUInt16LE(p);
      p += 2;
      pushes.push(script.subarray(p, p + len));
      p += len;
      continue;
    }
    if (op === 0x4e && p + 4 <= script.length) {
      const len = script.readUInt32LE(p);
      p += 4;
      pushes.push(script.subarray(p, p + len));
      p += len;
      continue;
    }
    // A non-push opcode inside the envelope: stop parsing this envelope.
    return pushes.length > 1 ? pushes : null;
  }
  return null; // no OP_ENDIF found
}

interface ParsedEnvelope {
  fields: Map<number, Buffer[]>;
}

/** Group data pushes into ord fields. */
function groupFields(pushes: Buffer[]): ParsedEnvelope {
  const fields = new Map<number, Buffer[]>();
  let current: number | null = null;

  for (const push of pushes) {
    // ord encodes the body tag (0) as OP_0, i.e. an empty push.
    const isTag =
      push.length === 0 || (push.length === 1 && KNOWN_TAGS.has(push[0]));
    if (isTag) {
      current = push.length === 0 ? 0 : push[0];
      if (!fields.has(current)) fields.set(current, []);
    } else if (current !== null) {
      fields.get(current)!.push(push);
    }
  }

  return { fields };
}

/** Enumerate every envelope found in a transaction, in input order. */
export function parseEnvelopes(tx: bitcoin.Transaction): ParsedEnvelope[] {
  const envelopes: ParsedEnvelope[] = [];

  for (const input of tx.ins) {
    const items = [Buffer.from(input.script), ...input.witness.map((w) => Buffer.from(w))];
    for (const item of items) {
      let from = 0;
      for (;;) {
        const at = item.indexOf(MARKER, from);
        if (at < 0) break;
        const pushes = readPushes(item, at + MARKER.length);
        if (pushes) envelopes.push(groupFields(pushes));
        // Continue after this marker even if parsing stopped early.
        from = at + MARKER.length;
      }
    }
  }

  return envelopes;
}

/** Serialized inscription ID (reversed txid + LE index) -> "txidindex". */
function decodeInscriptionId(bytes: Buffer): string | null {
  if (bytes.length < 32 || bytes.length > 36) return null;
  const txid = Buffer.from(bytes.subarray(0, 32)).reverse().toString("hex");
  const indexBytes = Buffer.alloc(4);
  bytes.subarray(32, 36).copy(indexBytes, 0);
  return `${txid}i${indexBytes.readUInt32LE(0)}`;
}

/**
 * Parent inscription IDs of an inscription, read from its reveal transaction.
 *
 * Returns the union of parent tags across all envelopes in the reveal tx
 * (batch reveals can put many envelopes in one transaction).
 */
export async function getParentIdsFromChain(inscriptionId: string): Promise<string[]> {
  const cached = PARENT_CACHE.get(inscriptionId);
  if (cached) return cached;

  const promise = (async () => {
    const txid = inscriptionId.split("i")[0];
    if (!/^[0-9a-f]{64}$/i.test(txid)) return [];
    const tx = await fetchTransaction(txid);
    const parents = new Set<string>();
    for (const envelope of parseEnvelopes(tx)) {
      for (const chunk of envelope.fields.get(3) ?? []) {
        const decoded = decodeInscriptionId(chunk);
        if (decoded) parents.add(decoded);
      }
    }
    return [...parents];
  })();

  PARENT_CACHE.set(inscriptionId, promise);
  promise.catch(() => PARENT_CACHE.delete(inscriptionId));
  return promise;
}

/** True when the inscription's chain-recorded parents include a collection parent. */
export async function hasCollectionParent(
  inscriptionId: string,
  collectionParentIds: string[]
): Promise<boolean> {
  const parents = await getParentIdsFromChain(inscriptionId);
  const wanted = new Set(collectionParentIds);
  return parents.some((p) => wanted.has(p));
}
