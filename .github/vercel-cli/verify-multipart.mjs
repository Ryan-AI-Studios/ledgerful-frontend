import assert from "node:assert/strict";
import undici from "undici";

// Exercise the CLI's installed Undici parser through its public API.
const bytes = new Uint8Array([0, 42, 255]);
const form = new undici.FormData();
form.set("label", "Ledgerful");
form.set("attachment", new Blob([bytes], { type: "application/octet-stream" }), "sample.bin");

const parsed = await new undici.Response(form).formData();
assert.equal(parsed.get("label"), "Ledgerful");

const attachment = parsed.get("attachment");
assert.equal(attachment?.name, "sample.bin");
assert.equal(attachment.type, "application/octet-stream");
assert.deepEqual(new Uint8Array(await attachment.arrayBuffer()), bytes);
console.log("Undici preserved the multipart text, file name, media type, and bytes.");
