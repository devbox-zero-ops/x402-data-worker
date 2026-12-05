export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0b1020"/><rect x="4" y="4" width="56" height="56" rx="11" fill="none" stroke="#5eead4" stroke-width="3"/><text x="32" y="40" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="22" font-weight="700" fill="#5eead4">402</text></svg>`;

// 16x16 brand pixel art ("402" badge): #0b1020 navy background + #5eead4 teal border & glyph
const PIXEL_GRID = [
  ".AAAAAAAAAAAAAA.",
  "A##############A",
  "A##############A",
  "A##############A",
  "A##############A",
  "A#A#A#AAAA#AAA#A",
  "A#A#A#A##A###A#A",
  "A#AAA#A##A#AAA#A",
  "A###A#A##A#A###A",
  "A###A#AAAA#AAA#A",
  "A##############A",
  "A##############A",
  "A##############A",
  "A##############A",
  "A##############A",
  ".AAAAAAAAAAAAAA.",
];

// BGRA tuples for Windows 32-bit RGBA ICO DIB
const PALETTE = {
  ".": [0x00, 0x00, 0x00, 0x00], // transparent rounded corner
  "#": [0x20, 0x10, 0x0b, 0xff], // #0b1020 background
  A: [0xd4, 0xea, 0x5e, 0xff],   // #5eead4 accent
};

function buildFaviconIcoBytes() {
  const width = 16;
  const height = 16;
  const headerSize = 6;
  const entrySize = 16;
  const dibHeaderSize = 40;
  const xorSize = width * height * 4; // 1024 bytes (32-bit BGRA)
  const andRowBytes = 4; // 16 bits padded to 32-bit boundary
  const andSize = height * andRowBytes; // 64 bytes
  const imageSize = dibHeaderSize + xorSize + andSize; // 1128 bytes
  const totalSize = headerSize + entrySize + imageSize; // 1150 bytes

  const buf = new ArrayBuffer(totalSize);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  // ICONDIR (6 bytes): reserved=0, type=1 (ICO), count=1
  view.setUint16(0, 0, true);
  view.setUint16(2, 1, true);
  view.setUint16(4, 1, true);

  // ICONDIRENTRY (16 bytes)
  bytes[6] = width;
  bytes[7] = height;
  bytes[8] = 0; // color count
  bytes[9] = 0; // reserved
  view.setUint16(10, 1, true); // color planes
  view.setUint16(12, 32, true); // bits per pixel
  view.setUint32(14, imageSize, true); // bytes in resource
  view.setUint32(18, headerSize + entrySize, true); // offset = 22

  // BITMAPINFOHEADER (40 bytes at offset 22)
  const dibOffset = 22;
  view.setUint32(dibOffset + 0, dibHeaderSize, true);
  view.setInt32(dibOffset + 4, width, true);
  view.setInt32(dibOffset + 8, height * 2, true); // XOR + AND mask height
  view.setUint16(dibOffset + 12, 1, true); // planes
  view.setUint16(dibOffset + 14, 32, true); // bit count
  view.setUint32(dibOffset + 16, 0, true); // BI_RGB (uncompressed)
  view.setUint32(dibOffset + 20, xorSize + andSize, true); // biSizeImage

  // Pixel data (XOR mask, bottom-up) + transparency bitmap (AND mask, bottom-up)
  const xorOffset = dibOffset + dibHeaderSize;
  const andOffset = xorOffset + xorSize;

  for (let y = 0; y < height; y += 1) {
    const srcRow = PIXEL_GRID[height - 1 - y];
    const rowAndBase = andOffset + y * andRowBytes;
    for (let x = 0; x < width; x += 1) {
      const ch = srcRow[x] || "#";
      const [b, g, r, a] = PALETTE[ch] || PALETTE["#"];
      const pxOffset = xorOffset + (y * width + x) * 4;
      bytes[pxOffset] = b;
      bytes[pxOffset + 1] = g;
      bytes[pxOffset + 2] = r;
      bytes[pxOffset + 3] = a;

      if (a === 0) {
        bytes[rowAndBase + (x >> 3)] |= 1 << (7 - (x & 7));
      }
    }
  }

  return bytes;
}

export const FAVICON_ICO_BYTES = buildFaviconIcoBytes();
