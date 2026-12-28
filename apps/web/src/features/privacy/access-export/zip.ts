/**
 * A ZIP written entry by entry, without compression or ZIP64: the caller keeps
 * an archive under 4 GB and 65,535 entries. No native module and no file
 * system, so it runs on every target.
 */

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index++) crc = CRC_TABLE[(crc ^ data[index]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Names are UTF-8. */
const UTF8 = 0x0800;

function record(size: number, write: (view: DataView) => void, name?: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(size + (name?.length ?? 0));
  write(new DataView(bytes.buffer));
  if (name) bytes.set(name, size);
  return bytes;
}

export function zipWriter(now = new Date()) {
  const time = (now.getUTCHours() << 11) | (now.getUTCMinutes() << 5) | (now.getUTCSeconds() >> 1);
  const date = ((now.getUTCFullYear() - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate();
  const directory: Uint8Array[] = [];
  let offset = 0;
  return {
    /** The bytes to send for one entry. */
    entry(path: string, data: Uint8Array): Uint8Array[] {
      const name = new TextEncoder().encode(path);
      const crc = crc32(data);
      const at = offset;
      const header = record(
        30,
        (view) => {
          view.setUint32(0, 0x04034b50, true);
          view.setUint16(4, 20, true);
          view.setUint16(6, UTF8, true);
          view.setUint16(10, time, true);
          view.setUint16(12, date, true);
          view.setUint32(14, crc, true);
          view.setUint32(18, data.length, true);
          view.setUint32(22, data.length, true);
          view.setUint16(26, name.length, true);
        },
        name,
      );
      directory.push(
        record(
          46,
          (view) => {
            view.setUint32(0, 0x02014b50, true);
            view.setUint16(4, 20, true);
            view.setUint16(6, 20, true);
            view.setUint16(8, UTF8, true);
            view.setUint16(12, time, true);
            view.setUint16(14, date, true);
            view.setUint32(16, crc, true);
            view.setUint32(20, data.length, true);
            view.setUint32(24, data.length, true);
            view.setUint16(28, name.length, true);
            view.setUint32(42, at, true);
          },
          name,
        ),
      );
      offset += header.length + data.length;
      return [header, data];
    },
    /** The central directory; nothing may follow it. */
    end(): Uint8Array[] {
      const size = directory.reduce((total, item) => total + item.length, 0);
      const tail = record(22, (view) => {
        view.setUint32(0, 0x06054b50, true);
        view.setUint16(8, directory.length, true);
        view.setUint16(10, directory.length, true);
        view.setUint32(12, size, true);
        view.setUint32(16, offset, true);
      });
      return [...directory, tail];
    },
  };
}
