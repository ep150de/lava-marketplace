import { Buffer } from "buffer";

/**
 * Build the tapscript witness for a bare inscription envelope.
 *
 * Bitcoin's tapscript rules require exactly one element on the stack after
 * execution. A bare envelope (OP_FALSE OP_IF ... OP_ENDIF) leaves the stack
 * empty, so an unused OP_TRUE argument is included; the script never consumes
 * it, and the final stack is exactly [true].
 *
 * Scripts that already leave a value (e.g. a leading <pubkey> CHECKSIG) are
 * detected by not starting with the envelope marker and get no extra argument.
 */
export function buildTapscriptWitness(
  script: Buffer,
  controlBlock: Buffer
): Buffer[] {
  const items: Buffer[] = [];
  const isBareEnvelope =
    script.length >= 6 &&
    script[0] === 0x00 &&
    script[1] === 0x63 &&
    script[script.length - 1] === 0x68;

  if (isBareEnvelope) items.push(Buffer.from([0x01])); // OP_TRUE
  items.push(script, controlBlock);
  return items;
}
