const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

const size = 256;
const pixels = Buffer.alloc((size * 4 + 1) * size);
for (let vertical = 0; vertical < size; vertical++) {
  for (let horizontal = 0; horizontal < size; horizontal++) {
    const offset = vertical * (size * 4 + 1) + 1 + horizontal * 4;
    const arrow = (horizontal > 54 && horizontal < 194 && Math.abs(vertical - 91) < 8) ||
      (horizontal > 63 && horizontal < 203 && Math.abs(vertical - 165) < 8) ||
      (horizontal >= 153 && horizontal <= 199 && Math.abs(Math.abs(vertical - 91) - (199 - horizontal)) < 10) ||
      (horizontal >= 57 && horizontal <= 103 && Math.abs(Math.abs(vertical - 165) - (horizontal - 57)) < 10);
    const radius = Math.hypot(Math.max(0, Math.abs(horizontal - 128) - 78), Math.max(0, Math.abs(vertical - 128) - 78));
    const color = arrow ? [82, 222, 197, 255] : radius < 44 ? [20, 42, 47, 255] : [0, 0, 0, 0];
    color.forEach((value, index) => { pixels[offset + index] = value; });
  }
}
const header = Buffer.alloc(13);
header.writeUInt32BE(size, 0);
header.writeUInt32BE(size, 4);
header[8] = 8;
header[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
  chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
const directory = path.join(__dirname, '..', 'assets');
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, 'icon.png'), png);
const iconHeader = Buffer.alloc(22);
iconHeader.writeUInt16LE(1, 2);
iconHeader.writeUInt16LE(1, 4);
iconHeader.writeUInt16LE(1, 10);
iconHeader.writeUInt16LE(32, 12);
iconHeader.writeUInt32LE(png.length, 14);
iconHeader.writeUInt32LE(22, 18);
fs.writeFileSync(path.join(directory, 'icon.ico'), Buffer.concat([iconHeader, png]));
