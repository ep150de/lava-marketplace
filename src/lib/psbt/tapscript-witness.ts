import { Buffer } from "buffer";

/**
 * Build the tapscript witness for an inscription envelope.
 *
 * Bitcoin's tapscript rules require exactly one element on the stack after
 * execution:
 *
 * - Signed scripts (a leading <pubkey> CHECKSIG before the envelope) leave the
 *   CHECKSIG result, so the witness is [signature, script, controlBlock].
 * - Bare envelopes (OP_FALSE OP_IF ... OP_ENDIF) leave an empty stack, so an
 *   unused OP_TRUE argument is added: [OP_TRUE, script, controlBlock].
 */
export function buildTapscriptWitness(
  script: Buffer,
  controlBlock: Buffer,
  signature?: Buffer
): Buffer[] {
  const items: Buffer[] = [];
  const isBareEnvelope =
    script.length >= 6 &&
    script[0] === 0x00 &&
    script[1] === 0x63 &&
    script[script.length - 1] === 0x68;

  if (signature) items.push(signature);
  else if (isBareEnvelope) items.push(Buffer.from([0x01])); // OP_TRUE

  items.push(script, controlBlock);
  return items;
}
