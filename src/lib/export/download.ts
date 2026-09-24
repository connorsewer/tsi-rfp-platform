/** A file built or read on the server, sent as a download. The name is ASCII-safe with the UTF-8 original alongside. */
export function fileResponse(buffer: Buffer, name: string, contentType: string): Response {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(buffer.length),
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}

export function docxResponse(buffer: Buffer, name: string): Response {
  return fileResponse(buffer, name, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
}

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
