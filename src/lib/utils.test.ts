import { describe, expect, it } from "vitest"
import { cn } from "./utils"

describe("cn", () => {
  it("keeps a size token beside a text color", () => {
    expect(cn("text-table", "text-muted-foreground")).toBe("text-table text-muted-foreground")
    expect(cn("text-reading text-tertiary")).toBe("text-reading text-tertiary")
  })
  it("lets a later size token win over an earlier one", () => {
    expect(cn("text-table", "text-title")).toBe("text-title")
    expect(cn("text-[13px]", "text-meta")).toBe("text-meta")
  })
  it("keeps design shadows apart from shadow colors", () => {
    expect(cn("shadow-raised", "shadow-overlay")).toBe("shadow-overlay")
  })
})
