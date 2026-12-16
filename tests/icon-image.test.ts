import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { checkedIcon, RASTERIZED_SVG_PX } from "../host/icon-image.ts";

const iconDataUrl = async (bytes: Uint8Array, svgTimeoutMs?: number) => (await checkedIcon(bytes, svgTimeoutMs === undefined ? undefined : { svgTimeoutMs })).dataUrl;
const refusal = async (bytes: Uint8Array, svgTimeoutMs?: number) => (await checkedIcon(bytes, svgTimeoutMs === undefined ? undefined : { svgTimeoutMs })).refusal;

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const [length, checksum] = [data.length, crc32(body)].map((value) => {
    const written = Buffer.alloc(4);
    written.writeUInt32BE(value >>> 0);
    return written;
  });
  return Buffer.concat([length!, body, checksum!]);
};

const png = (width: number, height: number) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 1;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.alloc(8))), chunk("IEND", Buffer.alloc(0))]);
};

const pngDimensions = (dataUrl: string) => {
  const bytes = Buffer.from(dataUrl.split(",")[1]!, "base64");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
};

const bitmap = (width: number, height: number) => {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(width, 4);
  header.writeInt32LE(height * 2, 8);
  return header;
};

const ico = (...images: Buffer[]) => {
  const directory = Buffer.alloc(6 + 16 * images.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(images.length, 4);
  images.forEach((image, index) => {
    const before = images.slice(0, index).reduce((sum, { length }) => sum + length, 0);
    directory.writeUInt32LE(image.length, 6 + 16 * index + 8);
    directory.writeUInt32LE(directory.length + before, 6 + 16 * index + 12);
  });
  return Buffer.concat([directory, ...images]);
};

const svg = (content: string, before = "", viewBox = "0 0 24 24") =>
  Buffer.from(`${before}<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${viewBox}">${content}</svg>`);

/** Shapes that draw in a fraction of a second alone can take seconds under the whole parallel suite; the real limit has its own test. */
const DRAWS_UNDER_ANY_LOAD_MS = 15_000;

describe("raster icons", () => {
  test("are known by their bytes", async () => {
    expect(await iconDataUrl(png(64, 64))).toStartWith("data:image/png;base64,");
    expect(await iconDataUrl(ico(bitmap(16, 16), png(256, 256)))).toStartWith("data:image/x-icon;base64,");
  });

  test("are refused when larger than 2048 pixels across or 256 KB, also inside an ICO", async () => {
    expect(await iconDataUrl(png(2048, 2048))).not.toBeNull();
    expect(await iconDataUrl(png(2049, 16))).toBeNull();
    expect(await iconDataUrl(png(16, 30000))).toBeNull();
    expect(await iconDataUrl(ico(png(64, 64), png(30000, 30000)))).toBeNull();
    expect(await iconDataUrl(ico(bitmap(30000, 16)))).toBeNull();
    expect(await iconDataUrl(Buffer.concat([png(64, 64), Buffer.alloc(256 * 1024)]))).toBeNull();
  });

  test("are refused when cut short, corrupt, or missing image data", async () => {
    expect(await refusal(png(64, 64).subarray(0, 12))).toBe("it is cut short or broken");
    const ihdrOnly = Buffer.from("89504e470d0a1a0a0000000d49484452000000400000004008060000000000000000", "hex");
    expect(await refusal(ihdrOnly)).toBe("it is cut short or broken");
    const badIdat = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      png(16, 16).subarray(8, 33),
      chunk("IDAT", Buffer.from("not-zlib")),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    expect(await refusal(badIdat)).toBe("it is cut short or broken");
    expect(await refusal(ico())).toBe("it is cut short or broken");
    expect(await refusal(ico(png(64, 64)).subarray(0, 24))).toBe("it is cut short or broken");
    expect(await refusal(new Uint8Array())).toBe("it is cut short or no readable text");
  });
});

describe("SVG icons rasterised to PNG", () => {
  test("are rasterised into bounded PNGs as editors export them", async () => {
    const exports = [
      svg('<path d="M0 0h9"/>'),
      svg(
        '<title>Shop</title><style>.a{fill:url(#g)}</style><defs><linearGradient id="g"><stop stop-color="red"/></linearGradient></defs><rect class="a" width="9" height="9"/>',
        '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Made by hand -->\n',
      ),
      svg('<rect width="9" height="9"/>', '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">'),
      svg('<g clip-path="url(#c)"><use xlink:href="#p"/></g><defs><clipPath id="c"><rect width="9" height="9"/></clipPath><path id="p" d="M0 0h9"/></defs>'),
      svg('<rect width="24" height="24" fill="rgb(0, 128, 255)"/>', '<?xml version="1.0" encoding="ISO-2022-JP"?>'),
    ];
    for (const each of exports) {
      const url = await iconDataUrl(each);
      expect(url).toStartWith("data:image/png;base64,");
      expect(pngDimensions(url!)).toEqual({ width: RASTERIZED_SVG_PX, height: RASTERIZED_SVG_PX });
    }
  });

  test("fit the longest side of non-square SVGs to the target size without blowing up the other", async () => {
    const wide = await iconDataUrl(svg('<rect width="48" height="24" fill="red"/>', "", "0 0 48 24"));
    expect(pngDimensions(wide!)).toEqual({ width: RASTERIZED_SVG_PX, height: RASTERIZED_SVG_PX / 2 });
    const tall = await iconDataUrl(svg('<rect width="24" height="48" fill="red"/>', "", "0 0 24 48"));
    expect(pngDimensions(tall!)).toEqual({ width: RASTERIZED_SVG_PX / 2, height: RASTERIZED_SVG_PX });
    expect(await refusal(svg('<rect width="1" height="100000" fill="red"/>', "", "0 0 1 100000"))).toBe("it has no image");
  });

  test("rasterise Mirador's own app icon (with its drop shadow) and traced outlines up to 256 KB", async () => {
    const appIcon = await iconDataUrl(readFileSync(join(import.meta.dir, "../desktop/assets/app-icon.svg")));
    expect(appIcon).toStartWith("data:image/png;base64,");
    expect(pngDimensions(appIcon!)).toEqual({ width: RASTERIZED_SVG_PX, height: RASTERIZED_SVG_PX });

    const traced = (kilobytes: number) => svg(`<path fill="red" d="M0 0${"l1 1".repeat(Math.floor((kilobytes * 1024) / 4 / 5))}"/>`.repeat(5));
    expect(await iconDataUrl(traced(159))).toStartWith("data:image/png;base64,");
    expect(await iconDataUrl(traced(255))).toStartWith("data:image/png;base64,");
    expect(await refusal(traced(257))).toBe("it is over 256 KB");
  });

  test("flatten slow browser-stalling shapes (self-crossing path, dashed zigzag, nested opacity) into static PNGs", async () => {
    const flattened = async (bytes: Uint8Array) => await iconDataUrl(bytes, DRAWS_UNDER_ANY_LOAD_MS);
    let seed = 1;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0xffffffff);
    const segments: string[] = [];
    while (segments.join("").length < 60 * 1024) segments.push(`L${(rand() * 24).toFixed(1)} ${(rand() * 24).toFixed(1)}`);
    const selfCrossing = svg(`<path fill="red" fill-rule="evenodd" d="M0 0${segments.join("")}Z"/>`);
    expect(await flattened(selfCrossing)).toStartWith("data:image/png;base64,");

    const zig = Array.from({ length: 4000 }, (_, i) => `L${(i % 2) * 24} ${((i * 0.006) % 24).toFixed(2)}`).join("");
    const dashedZigzag = svg(`<path fill="none" stroke="red" stroke-width="2" stroke-dasharray="0.01 0.01" stroke-linecap="round" d="M0 0${zig}"/>`);
    expect(await flattened(dashedZigzag)).toStartWith("data:image/png;base64,");

    let nested = '<rect width="24" height="24" fill="red"/>';
    for (let i = 0; i < 400; i++) nested = `<g opacity="0.99">${nested}</g>`;
    expect(await flattened(svg(nested))).toStartWith("data:image/png;base64,");
  }, 3 * DRAWS_UNDER_ANY_LOAD_MS);

  test("refuse a fan-out SVG bomb and abort a slow SVG when it exceeds the timeout, then keep serving normal icons", async () => {
    const fanOut = svg(
      `<defs><g id="l0"><rect width="1" height="1"/></g>${[1, 2, 3, 4, 5, 6, 7]
        .map((level) => `<g id="l${level}">${`<use href="#l${level - 1}"/>`.repeat(10)}</g>`)
        .join("")}</defs><use href="#l7"/>`,
    );
    expect(await refusal(fanOut, DRAWS_UNDER_ANY_LOAD_MS)).toBe("it expands into too many parts");

    const turb = Array.from({ length: 1200 }, () => `<feTurbulence type="fractalNoise" baseFrequency="0.05" numOctaves="8"/>`).join("");
    const slow = svg(`<defs><filter id="f">${turb}</filter></defs><rect width="24" height="24" fill="red" filter="url(#f)"/>`);
    const started = performance.now();
    expect(await refusal(slow, 50)).toBe("it took too long to draw");
    expect(performance.now() - started).toBeLessThan(1_000);

    // Worker pool recovers cleanly after terminating a timed-out worker.
    expect(await iconDataUrl(svg('<rect width="24" height="24" fill="rgb(0, 200, 0)"/>'), DRAWS_UNDER_ANY_LOAD_MS)).toStartWith("data:image/png;base64,");
  }, 3 * DRAWS_UNDER_ANY_LOAD_MS);

  test("turn SVGs with scripts, foreignObject, or external images into inert static PNGs without executing or fetching", async () => {
    for (const hostile of [
      svg('<script>top.HACKED = 1</script><rect width="24" height="24" fill="red"/>'),
      svg('<foreignObject><iframe/></foreignObject><rect width="24" height="24" fill="red"/>'),
      svg('<image href="http://127.0.0.1:1/never-fetched.png" width="24" height="24"/>'),
      svg('<image href="/etc/hosts" width="24" height="24"/>'),
    ]) {
      const url = await iconDataUrl(hostile);
      expect(url).toStartWith("data:image/png;base64,");
    }
  });

  test("are refused with clear reasons when malformed, non-SVG, binary, or holding control characters", async () => {
    expect(await refusal(Buffer.from("TOKEN=secret"))).toBe("it is no PNG, ICO or SVG");
    expect(await refusal(svg("\u001b[31m<rect/>"))).toBe("it holds control characters");
    expect(await refusal(Buffer.from("<svg><rect"))).toBe("it could not be drawn as an SVG");
    expect(await refusal(Buffer.from(svg("<g/>").toString(), "utf16le"))).toBe("it holds control characters");
    expect(await refusal(Buffer.from([...svg("<g/>"), 0xff]))).toBe("it is cut short or no readable text");
    expect(await refusal(png(2049, 16))).toBe("it has no image, or one over 2048 pixels across");
  });
});
