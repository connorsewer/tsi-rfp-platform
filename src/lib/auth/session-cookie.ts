import { cookies } from "next/headers";
import { SESSION_COOKIE } from "@/lib/shell/actor";
import { SESSION_MAX_DAYS } from "./accounts";

/** D-089. The session cookie. It lasts as long as a session can (G-07a); the row says when it really ends. */
export async function setSessionCookie(token: string) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_DAYS * 86_400,
  });
}
