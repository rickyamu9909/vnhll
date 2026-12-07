import { NextRequest } from "next/server";
import { getSession, requireAdmin } from "@/lib/auth";
import { jsonFail, jsonOk } from "@/lib/api";
import { purgeNonVnTrackPoints, readOrderTrack } from "@/lib/track-store";

type Ctx = { params: { id: string } };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const user = await getSession();
  if (!requireAdmin(user)) return jsonFail("未登录或无权限", 401);
  const track = await readOrderTrack(params.id);
  if (!track) return jsonFail("订单不存在", 404);
  return jsonOk(track);
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const user = await getSession();
  if (!requireAdmin(user)) return jsonFail("未登录或无权限", 401);
  const body = await req.json().catch(() => ({}));
  if (String(body.action || "") !== "purge_outside_vn") return jsonFail("未知操作");
  return jsonOk(await purgeNonVnTrackPoints(params.id));
}
