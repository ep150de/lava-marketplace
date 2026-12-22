import { NextResponse } from "next/server";
import { createMintPsbts, fetchCommitOutput } from "@/lib/inscribe";
import {
  MINT_COLLECTION_NAME,
  MINT_POSTAGE_SATS,
  MINT_PRICE_SATS,
  WALL_DELEGATE_INSCRIPTION_ID,
} from "@/lib/mint/config";
import config from "../../../../../marketplace.config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Build the reveal PSBT against the REAL broadcast commit txid.
 * With verify=true, checks the commit output on-chain first (resume path).
 */
export async function POST(req: Request) {
  try {
    const body = await req.json();
    const required = [
      "ordinalsAddress", "ordinalsPublicKey", "paymentAddress", "paymentPublicKey", "commitTxid",
    ];
    for (const key of required) {
      if (!body[key]) return NextResponse.json({ error: `Missing ${key}` }, { status: 400 });
    }
    const feeRate = Number(body.feeRateSatVb);
    if (!Number.isFinite(feeRate) || feeRate <= 0) {
      return NextResponse.json({ error: "Invalid fee rate" }, { status: 400 });
    }

    const result = await createMintPsbts({
      delegateInscriptionId: body.delegateInscriptionId || WALL_DELEGATE_INSCRIPTION_ID,
      parent: body.parent,
      metadata: body.metadata ?? { collection: MINT_COLLECTION_NAME },
      ordinalsAddress: body.ordinalsAddress,
      ordinalsPublicKey: body.ordinalsPublicKey,
      paymentAddress: body.paymentAddress,
      paymentPublicKey: body.paymentPublicKey,
      artistAddress: body.artistAddress || config.marketplace.feeAddress,
      postageSats: Number(body.postageSats) || MINT_POSTAGE_SATS,
      artistFeeSats: Number(body.artistFeeSats) || MINT_PRICE_SATS,
      feeRateSatVb: feeRate,
      requireCommitSignature: body.requireCommitSignature !== false,
      commitTxidOverride: body.commitTxid,
    });

    if (body.verify) {
      const commit = await fetchCommitOutput(body.commitTxid);
      if (commit.address !== result.commitAddress || commit.valueSats !== result.commitValueSats) {
        return NextResponse.json(
          { error: "Commit output does not match the expected vault commitment" },
          { status: 409 }
        );
      }
    }

    return NextResponse.json({
      revealPsbtBase64: result.revealPsbtBase64,
      revealSignInputs: result.revealSignInputs,
      revealMinerFeeSats: result.revealMinerFeeSats,
      commitAddress: result.commitAddress,
      commitValueSats: result.commitValueSats,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to build reveal" },
      { status: 400 }
    );
  }
}
