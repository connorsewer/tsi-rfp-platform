import { beforeEach, describe, expect, it, vi } from "vitest";

// The gates every act calls (D-089, D-075): who may change something, and who may make a super admin edit.
const jar = vi.hoisted(() => ({ cookies: {} as Record<string, string>, authorization: null as string | null }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name in jar.cookies ? { name, value: jar.cookies[name] } : undefined) }),
  headers: async () => ({ get: (name: string) => (name.toLowerCase() === "authorization" ? jar.authorization : null) }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => undefined }) }) }) }) }));
vi.mock("@/lib/today/acts", () => ({ openActs: () => [] }));
vi.mock("@/lib/auth/accounts", () => ({
  sessionPerson: (_db: unknown, token: string | undefined) =>
    token ? { personId: `p-${token}`, actorId: `a-${token}`, name: token, email: null, role: token } : null,
}));

import { adminToken } from "./admin-gate";
import { acting, READ_ONLY, reader, superAdmin, writer } from "./me";

describe("role gates", () => {
  beforeEach(() => {
    jar.cookies = {};
    jar.authorization = null;
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
    vi.stubEnv("SITE_PASSWORD", "");
  });

  describe("with sign-in off", () => {
    it("lets the demo actor write", async () => {
      expect((await writer()).ok).toBe(true);
      await expect(acting()).resolves.toBeTruthy();
    });

    it("allows super admin edits when no admin password is set", async () => {
      expect((await superAdmin()).ok).toBe(true);
    });

    // D-157. An action posted to an open path (/r/, /welcome/) skips the proxy's password check.
    describe("behind a site password", () => {
      const basic = (pass: string) => "Basic " + Buffer.from(`anyone:${pass}`).toString("base64");
      beforeEach(() => vi.stubEnv("SITE_PASSWORD", "s3cret-site"));

      it("is nobody without the password, so every gate refuses", async () => {
        expect((await reader()).ok).toBe(false);
        expect((await writer()).ok).toBe(false);
        expect((await superAdmin()).ok).toBe(false);
        await expect(acting()).rejects.toThrow();
        jar.authorization = basic("wrong");
        expect((await writer()).ok).toBe(false);
        expect((await superAdmin()).ok).toBe(false);
      });

      it("refuses a super admin edit without the password even when no admin password is set", async () => {
        expect(await superAdmin()).toMatchObject({ ok: false });
        expect((await superAdmin()) as { admin?: true }).not.toHaveProperty("admin");
      });

      it("is the demo actor with the password", async () => {
        jar.authorization = basic("s3cret-site");
        expect((await reader()).ok).toBe(true);
        expect((await writer()).ok).toBe(true);
        expect((await superAdmin()).ok).toBe(true);
        await expect(acting()).resolves.toBeTruthy();
      });
    });

    it("asks for the admin password when one is set, and accepts its cookie", async () => {
      vi.stubEnv("ADMIN_PASSWORD", "hunter2");
      expect(await superAdmin()).toMatchObject({ ok: false, admin: true });
      jar.cookies.rfx_admin = adminToken("hunter2");
      expect((await superAdmin()).ok).toBe(true);
    });
  });

  describe("with sign-in on", () => {
    beforeEach(() => vi.stubEnv("SIGN_IN", "on"));

    it("refuses everything without a session", async () => {
      expect(await reader()).toMatchObject({ ok: false, code: "signed_out" });
      expect((await writer()).ok).toBe(false);
      expect((await superAdmin()).ok).toBe(false);
      await expect(acting()).rejects.toThrow();
    });

    it("lets a viewer read but not change anything", async () => {
      jar.cookies.rfx_session = "viewer";
      expect(await reader()).toMatchObject({ ok: true, me: { actorId: "a-viewer" } });
      expect(await writer()).toMatchObject({ ok: false, message: READ_ONLY });
      await expect(acting()).rejects.toThrow(READ_ONLY);
      expect((await superAdmin()).ok).toBe(false);
    });

    it("lets a writer change things but not make super admin edits", async () => {
      jar.cookies.rfx_session = "writer";
      expect((await writer()).ok).toBe(true);
      await expect(acting()).resolves.toBe("a-writer");
      expect((await superAdmin()).ok).toBe(false);
    });

    it("lets a super admin do both, whatever the admin password", async () => {
      vi.stubEnv("ADMIN_PASSWORD", "hunter2");
      jar.cookies.rfx_session = "super_admin";
      expect((await writer()).ok).toBe(true);
      expect((await superAdmin()).ok).toBe(true);
    });
  });
});
