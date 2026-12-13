// Optional shared-secret gate. Set APP_TOKEN before you expose the app (tunnel, deploy):
// open /?token=<APP_TOKEN> once and a cookie keeps you in. Webhooks stay open; they verify signatures.
// The stand-in store (/store) stays open too: Notte's cloud browser has to reach it. Its test API checks its own token.
import { NextResponse, type NextRequest } from "next/server";

const isOpen = (path: string) =>
  path.startsWith("/api/photon/") || path.startsWith("/api/primitive/") || path === "/store" || path.startsWith("/store/");

export function proxy(req: NextRequest) {
  const token = process.env.APP_TOKEN;
  const path = req.nextUrl.pathname;
  if (!token || isOpen(path)) return NextResponse.next();
  if (req.nextUrl.searchParams.get("token") === token) {
    const res = NextResponse.redirect(new URL(path, req.url));
    res.cookies.set("app_token", token, { httpOnly: true, sameSite: "lax", secure: req.nextUrl.protocol === "https:" });
    return res;
  }
  if (req.cookies.get("app_token")?.value === token) return NextResponse.next();
  return new NextResponse("Unauthorized. Open /?token=<APP_TOKEN> once.", { status: 401 });
}

export const config = { matcher: ["/((?!_next/|favicon.ico).*)"] };
