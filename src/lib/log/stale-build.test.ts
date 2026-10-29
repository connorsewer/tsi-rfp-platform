import { describe, expect, it } from "vitest";
import { isMissingAction, isStaleBuild, readBuild } from "./stale-build";

describe("isStaleBuild", () => {
  it("knows a page left open across a deploy", () => {
    expect(isStaleBuild({ name: "UnrecognizedActionError", message: 'Server Action "7fc6" was not found on the server.' })).toBe(true);
    expect(isStaleBuild({ name: "Error", message: 'Server Action "7fc6279063" was not found on the server. \nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action' })).toBe(true);
    expect(isStaleBuild({ name: "ChunkLoadError", message: "Loading chunk 123 failed." })).toBe(true);
    expect(isStaleBuild({ name: "Error", message: "Loading CSS chunk app/layout failed" })).toBe(true);
    // A server action answered by a deploy mid-swap (Requirements page, 2026-10-16).
    expect(isStaleBuild({ name: "Error", message: "An unexpected response was received from the server." })).toBe(true);
  });
  it("leaves every other error alone", () => {
    expect(isStaleBuild({ name: "TypeError", message: "Cannot read properties of undefined" })).toBe(false);
    expect(isStaleBuild(null)).toBe(false);
  });
});

describe("isMissingAction", () => {
  it("knows the answer to a server action the build doesn't have", () => {
    expect(isMissingAction(new Response(null, { status: 404, headers: { "x-nextjs-action-not-found": "1" } }))).toBe(true);
    expect(isMissingAction(new Response(null, { status: 404 }))).toBe(false);
    expect(isMissingAction(new Response("ok"))).toBe(false);
  });
});

describe("readBuild", () => {
  it("takes only a build id", () => {
    expect(readBuild({ build: "Xk3_9-aZ" })).toBe("Xk3_9-aZ");
    expect(readBuild({ build: "<html>" })).toBeNull();
    expect(readBuild({ build: "" })).toBeNull();
    expect(readBuild({})).toBeNull();
    expect(readBuild(null)).toBeNull();
    expect(readBuild("<!doctype html>")).toBeNull();
  });
});
