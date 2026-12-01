/**
 * Binary ⇄ base64 codecs for weight arrays. Uses `btoa`/`atob`, which exist in Workers, browsers
 * and Node ≥ 16, so the same model JSON loads everywhere (no `Buffer`).
 */

// Present in Workers, browsers and Node ≥ 16; declared here because the core compiles without DOM/Node typings.
declare const btoa: (data: string) => string;
declare const atob: (data: string) => string;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Little-endian float32 base64 (the exported model format; half the size of float64). */
export function encodeF32(values: ArrayLike<number>): string {
  const out = new ArrayBuffer(values.length * 4);
  const view = new DataView(out);
  for (let i = 0; i < values.length; i++) view.setFloat32(i * 4, values[i] as number, true);
  return bytesToBase64(new Uint8Array(out));
}

export function decodeF32(text: string): Float64Array {
  const bytes = base64ToBytes(text);
  if (bytes.length % 4 !== 0) throw new Error("float32 payload length is not a multiple of 4");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float64Array(bytes.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/** Little-endian float64 base64 (exact; used for resumable trainer state and datasets). */
export function encodeF64(values: ArrayLike<number>): string {
  const out = new ArrayBuffer(values.length * 8);
  const view = new DataView(out);
  for (let i = 0; i < values.length; i++) view.setFloat64(i * 8, values[i] as number, true);
  return bytesToBase64(new Uint8Array(out));
}

export function decodeF64(text: string): Float64Array {
  const bytes = base64ToBytes(text);
  if (bytes.length % 8 !== 0) throw new Error("float64 payload length is not a multiple of 8");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float64Array(bytes.length / 8);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat64(i * 8, true);
  return out;
}
