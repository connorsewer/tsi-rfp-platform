import { afterEach, describe, expect, it, vi } from "vitest";
import { PREF_COOKIES } from "./prefs";
import { viewingAsWriter } from "./view-as";

const jar = { value: undefined as string | undefined };
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => (name === PREF_COOKIES.viewAs && jar.value ? { value: jar.value } : undefined) }) }));

afterEach(() => {
  jar.value = undefined;
  vi.unstubAllEnvs();
});

describe("See as writer", () => {
  it("applies to a signed-in super admin who chose it, and to no one else", async () => {
    vi.stubEnv("SIGN_IN", "on");
    jar.value = "writer";
    expect(await viewingAsWriter("super_admin")).toBe(true);
    // A cookie in a writer's or viewer's browser changes nothing: the view only ever steps down from super admin.
    expect(await viewingAsWriter("writer")).toBe(false);
    expect(await viewingAsWriter("viewer")).toBe(false);
    expect(await viewingAsWriter(undefined)).toBe(false);
  });

  it("is off by default, for any other value, and with sign-in off", async () => {
    vi.stubEnv("SIGN_IN", "on");
    expect(await viewingAsWriter("super_admin")).toBe(false);
    jar.value = "viewer";
    expect(await viewingAsWriter("super_admin")).toBe(false);
    vi.stubEnv("SIGN_IN", "off");
    jar.value = "writer";
    expect(await viewingAsWriter("super_admin")).toBe(false);
  });
});
