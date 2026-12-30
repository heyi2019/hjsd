import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

// 仅在镜像构建阶段运行，顺序压缩以限制峰值内存。
const root = "dist/assets";
for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(js|css|svg)$/.test(entry.name)) continue;
  const file = join(entry.parentPath, entry.name);
  const source = readFileSync(file);
  if (source.length <= 1024) continue;
  const gzip = gzipSync(source, { level: 9 });
  writeFileSync(file + ".gz", gzip);
  const brotli = brotliCompressSync(source, {
    params: {
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_QUALITY]: 11,
    },
  });
  if (brotli.length < gzip.length) writeFileSync(file + ".br", brotli);
}
