import { getSession } from "@/lib/auth";
import { jsonOk } from "@/lib/api";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const user = await getSession();
  if (!user) return jsonOk(null);
  const row = await prisma.user.findUnique({
    where: { id: user.id },
    select: { id: true, username: true, role: true, status: true, displayName: true, locale: true, phone: true, carrierKind: true },
  });
  if (!row) return jsonOk(null);
  return jsonOk({
    id: row.id,
    username: row.username,
    role: row.role,
    status: row.status,
    displayName: row.displayName,
    locale: row.locale,
    phone: row.phone,
    carrierKind: row.carrierKind,
  });
}
