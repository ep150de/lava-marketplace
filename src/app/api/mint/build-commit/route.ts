import { NextResponse } from "next/server";
import { createMintPsbts } from "@/lib/inscribe";
import {
  MINT_COLLECTION_NAME,
  MINT_POSTAGE_SATS,
  MINT_PRICE_SATS,
  WALL_DELEGATE_INSCRIPTION_ID,
} from "@/lib/mint/config";
import config from "../../../../../marketplace.config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Build the commit PSBT for a mint. Stateless: all inputs come from the client. */
export async function POST(req: Request) {
  try {
    const body = await req.json();
    const required = ["ordinalsAddress", "ordinalsPublicKey", "paymentAddress", "paymentPublicKey"];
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
    });

    return NextResponse.json({
      commitPsbtBase64: result.commitPsbtBase64,
      commitSignInputs: result.commitSignInputs,
      commitAddress: result.commitAddress,
      commitValueSats: result.commitValueSats,
      commitMinerFeeSats: result.commitMinerFeeSats,
      revealMinerFeeSats: result.revealMinerFeeSats,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to build commit" },
      { status: 400 }
    );
  }
}
