import { beforeEach, describe, expect, it, vi } from "vitest";

// The gates every act calls (D-089, D-075): who may change something, and who may make a super admin edit.
const jar = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name in jar.cookies ? { name, value: jar.cookies[name] } : undefined) }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => undefined }) }) }) }) }));
vi.mock("@/lib/today/acts", () => ({ openActs: () => [] }));
vi.mock("@/lib/auth/accounts", () => ({
  sessionPerson: (_db: unknown, token: string | undefined) =>
    token ? { personId: `p-${token}`, actorId: `a-${token}`, name: token, email: null, role: token } : null,
}));

import { adminToken } from "./admin-gate";
import { acting, READ_ONLY, superAdmin, writer } from "./me";

describe("role gates", () => {
  beforeEach(() => {
    jar.cookies = {};
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
  });

  describe("with sign-in off", () => {
    it("lets the demo actor write", async () => {
      expect((await writer()).ok).toBe(true);
      await expect(acting()).resolves.toBeTruthy();
    });

    it("allows super admin edits when no admin password is set", async () => {
      expect((await superAdmin()).ok).toBe(true);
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
      expect((await writer()).ok).toBe(false);
      expect((await superAdmin()).ok).toBe(false);
      await expect(acting()).rejects.toThrow();
    });

    it("lets a viewer read but not change anything", async () => {
      jar.cookies.rfx_session = "viewer";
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
