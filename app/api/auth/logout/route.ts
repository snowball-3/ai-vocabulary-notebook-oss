import { NextResponse } from "next/server";
import {
  SESSION_COOKIE_NAME,
  getClearedSessionCookieOptions,
} from "@/lib/server/auth";

/** 登出：清除会话 cookie（幂等，未登录调用也返回 ok） */
export async function POST() {
  const response = NextResponse.json({ ok: true });
  const options = getClearedSessionCookieOptions();
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: options.httpOnly,
    path: options.path,
    sameSite: options.sameSite,
    secure: options.secure,
    maxAge: options.maxAge,
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
