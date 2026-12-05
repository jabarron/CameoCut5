// A project file (.cameocut5): the whole sheet in one file, for a backup or to open on another
// computer. It's the autosave's content as JSON, with the artwork masks written as base64 and the
// whole thing gzipped. Plain (not gzipped) JSON also opens.

export const PROJECT_EXTENSION = ".cameocut5";

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** JSON can't hold byte arrays, so they travel as `{ "__u8": "<base64>" }`. */
export function projectToText(project: unknown): string {
  return JSON.stringify(project, (_key, value) => (value instanceof Uint8Array ? { __u8: toBase64(value) } : value));
}

export function projectFromText(text: string): unknown {
  return JSON.parse(text, (_key, value) => (value && typeof value === "object" && typeof (value as { __u8?: unknown }).__u8 === "string" ? fromBase64((value as { __u8: string }).__u8) : value));
}

export async function encodeProject(project: unknown): Promise<Blob> {
  const stream = new Blob([projectToText(project)]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).blob();
}

export async function decodeProject(bytes: Uint8Array): Promise<unknown> {
  const gzipped = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  const text = gzipped ? await new Response(new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream("gzip"))).text() : new TextDecoder().decode(bytes);
  return projectFromText(text);
}
