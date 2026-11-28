import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { ArchiveReader, libarchiveWasm } from 'libarchive-wasm';

const destination = new URL('../src/shared/font-files/', import.meta.url);
const fonts = [
  {
    file: 'LXGWWenKaiGB-Regular.ttf',
    url: 'https://github.com/lxgw/LxgwWenKaiGB/releases/download/v1.530/LXGWWenKaiGB-Regular.ttf',
    sha256: '5561d48097d92e5ab99fe7b1459d381bbcdff533bfc479207b089c6860c3990e',
  },
  {
    file: 'SourceHanSansSC-VF.otf.woff2',
    url: 'https://raw.githubusercontent.com/adobe-fonts/source-han-sans/6c709ca72d3d7c46ab42ebecc1a26e7d69595a37/Variable/WOFF2/OTF/SourceHanSansSC-VF.otf.woff2',
    sha256: '085cc88c530b9c434165ab926f81608a55b24e60e05719f3d41340ac45d9c62f',
  },
  {
    file: 'SourceHanSerifSC-VF.otf.woff2',
    url: 'https://raw.githubusercontent.com/adobe-fonts/source-han-serif/7889f11bf31170b5d092a083b357c8c8130f89e0/Variable/WOFF2/OTF/SourceHanSerifSC-VF.otf.woff2',
    sha256: '3b9451444b4a3554ab061a43cb79dc11c72c0dbc381f148c56c542dca9c0a7e3',
  },
  {
    file: 'SarasaMonoSC-Regular.ttf',
    url: 'https://github.com/be5invis/Sarasa-Gothic/releases/download/v1.0.44/SarasaMonoSC-TTF-1.0.44.7z',
    archiveSha256: '202e7dc6edf6edc8b289be28784e2b92e4fcff6e77d3df5ffe780073d9abd2d7',
    sha256: '5b772d5570ca1f09e478c530ef3570934c3979a139e0d018e3fa7e6a8716105d',
  },
];

function verify(bytes, expected, label) {
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== expected) {
    throw new Error(`${label} 的 SHA-256 不符：预期 ${expected}，实际 ${actual}`);
  }
}

async function unpack(bytes, file) {
  const module = await libarchiveWasm();
  const archive = new ArchiveReader(module, new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  try {
    for (const entry of archive.entries()) {
      if (entry.getPathname() === file) return Buffer.from(entry.readData());
    }
    throw new Error(`更纱字体归档缺少 ${file}`);
  } finally {
    archive.free();
  }
}

async function prepare({ file, url, sha256, archiveSha256 }) {
  const target = new URL(file, destination);
  const cached = await readFile(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (cached) {
    verify(cached, sha256, `本地字体 ${file}（删除该文件后重新下载）`);
    console.log(`[fonts] 已校验本地 ${file}`);
    return;
  }

  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`下载 ${file} 失败：HTTP ${response.status} ${url}`);
  let bytes = Buffer.from(await response.arrayBuffer());
  if (archiveSha256) {
    verify(bytes, archiveSha256, url);
    bytes = await unpack(bytes, file);
  }
  verify(bytes, sha256, file);

  const staging = new URL(`${file}.${randomUUID()}.part`, destination);
  try {
    await writeFile(staging, bytes, { flag: 'wx' });
    await rename(staging, target);
  } finally {
    await rm(staging, { force: true });
  }
  console.log(`[fonts] 已下载并校验 ${file}`);
}

await mkdir(destination, { recursive: true });
await Promise.all(fonts.map(prepare));
