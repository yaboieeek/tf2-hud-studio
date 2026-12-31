function rgb565(c) {
  const r = ((c >> 11) & 0x1f) * 255 / 31;
  const g = ((c >> 5) & 0x3f) * 255 / 63;
  const b = (c & 0x1f) * 255 / 31;
  return [Math.round(r), Math.round(g), Math.round(b)];
}
function clamp(v) { return v < 0 ? 0 : v > 255 ? 255 : v; }
export function decodeDXT1(data, offset, w, h) {
  const out = new Uint8Array(w * h * 4);
  const bw = Math.max(1, Math.ceil(w / 4)), bh = Math.max(1, Math.ceil(h / 4));
  const view = new DataView(data.buffer,data.byteOffset,data.byteLength);
  let p = offset;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const c0 = view.getUint16(p, true), c1 = view.getUint16(p + 2, true);
      const idx = view.getUint32(p + 4, true); p += 8;
      const [r0, g0, b0] = rgb565(c0), [r1, g1, b1] = rgb565(c1);
      const pal = [[r0, g0, b0, 255], [r1, g1, b1, 255]];
      if (c0 > c1) {
        pal.push([Math.round((2 * r0 + r1) / 3), Math.round((2 * g0 + g1) / 3), Math.round((2 * b0 + b1) / 3), 255]);
        pal.push([Math.round((r0 + 2 * r1) / 3), Math.round((g0 + 2 * g1) / 3), Math.round((b0 + 2 * b1) / 3), 255]);
      } else {
        pal.push([Math.round((r0 + r1) / 2), Math.round((g0 + g1) / 2), Math.round((b0 + b1) / 2), 255]);
        pal.push([0, 0, 0, 0]);
      }
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        const px = bx * 4 + x, py = by * 4 + y;
        if (px >= w || py >= h) continue;
        const ci = (idx >> (2 * (y * 4 + x))) & 3;
        const c = pal[ci]; const o = (py * w + px) * 4;
        out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = c[3];
      }
    }
  }
  return out;
}
export function decodeDXT5(data, offset, w, h) {
  const out = new Uint8Array(w * h * 4);
  const bw = Math.max(1, Math.ceil(w / 4)), bh = Math.max(1, Math.ceil(h / 4));
  const view = new DataView(data.buffer,data.byteOffset,data.byteLength);
  let p = offset;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const a0 = data[p], a1 = data[p + 1];
      let abits = 0n;
      for (let i = 0; i < 6; i++) abits |= BigInt(data[p + 2 + i]) << BigInt(8 * i);
      const c0 = view.getUint16(p + 8, true), c1 = view.getUint16(p + 10, true);
      const idx = view.getUint32(p + 12, true); p += 16;
      const [r0, g0, b0] = rgb565(c0), [r1, g1, b1] = rgb565(c1);
      const pal = [[r0, g0, b0], [r1, g1, b1],
        [Math.round((2 * r0 + r1) / 3), Math.round((2 * g0 + g1) / 3), Math.round((2 * b0 + b1) / 3)],
        [Math.round((r0 + 2 * r1) / 3), Math.round((g0 + 2 * g1) / 3), Math.round((b0 + 2 * b1) / 3)]];
      const apal = [a0, a1];
      if (a0 > a1) { for (let i = 1; i < 7; i++) apal.push(Math.round(((7 - i) * a0 + i * a1) / 7)); }
      else { for (let i = 1; i < 5; i++) apal.push(Math.round(((5 - i) * a0 + i * a1) / 5)); apal.push(0, 255); }
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        const px = bx * 4 + x, py = by * 4 + y;
        if (px >= w || py >= h) continue;
        const ci = (idx >> (2 * (y * 4 + x))) & 3;
        const ai = Number((abits >> BigInt(3 * (y * 4 + x))) & 7n);
        const c = pal[ci]; const o = (py * w + px) * 4;
        out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = apal[ai];
      }
    }
  }
  return out;
}

