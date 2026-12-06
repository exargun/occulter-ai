/**
 * Telecharge hors navigateur un profil Tiny OCR local (Apache 2.0) + le
 * binaire WASM ONNX Runtime local, et genere un manifeste `SHA256SUMS.txt`.
 *
 * Ce script tourne en CLI Node.js uniquement (jamais bundle dans `dist/`).
 *
 * Usage :
 *   npm run ocr:download -- --model sumo-tiny --out ./modele-ocr
 *   npm run ocr:download -- --model ppocrv5-latin --out ./modele-ocr-v5
 */

import { createHash } from 'node:crypto';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { OCR_WASM_FILENAME, type OcrProfileId } from '../src/ocr/catalog.ts';

interface DownloadSpec {
  readonly url: string;
  readonly localName: string;
}

const HF_ORIGIN = 'https://huggingface.co';

const PROFILE_SPECS: Record<OcrProfileId, readonly DownloadSpec[]> = {
  'sumo-tiny': [
    {
      url: `${HF_ORIGIN}/docsumo/sumoOCR-tiny/resolve/main/sumoocr/models/det.onnx`,
      localName: 'det.onnx',
    },
    {
      url: `${HF_ORIGIN}/docsumo/sumoOCR-tiny/resolve/main/sumoocr/models/rec.onnx`,
      localName: 'rec.onnx',
    },
    {
      url: `${HF_ORIGIN}/docsumo/sumoOCR-tiny/resolve/main/sumoocr/models/rec.classes.json`,
      localName: 'rec.classes.json',
    },
    {
      url: `${HF_ORIGIN}/docsumo/sumoOCR-tiny/resolve/main/sumoocr/models/config.json`,
      localName: 'config.json',
    },
  ],
  'ppocrv5-latin': [
    {
      url: `${HF_ORIGIN}/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/main/inference.onnx`,
      localName: 'det.onnx',
    },
    {
      url: `${HF_ORIGIN}/monkt/paddleocr-onnx/resolve/main/languages/latin/rec.onnx`,
      localName: 'rec.onnx',
    },
    {
      url: `${HF_ORIGIN}/monkt/paddleocr-onnx/resolve/main/languages/latin/dict.txt`,
      localName: 'dict.txt',
    },
  ],
};

function parseArgs(argv: readonly string[]): { readonly model: OcrProfileId; readonly outDir: string } {
  let model: OcrProfileId = 'sumo-tiny';
  let outDir = './modele-ocr';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--model' && argv[i + 1] !== undefined) {
      const val = argv[i + 1];
      if (val !== 'sumo-tiny' && val !== 'ppocrv5-latin') {
        throw new Error(`Profil inconnu "${String(val)}". Utilisez sumo-tiny ou ppocrv5-latin.`);
      }
      model = val;
      i += 1;
    } else if (arg === '--out') {
      const nextVal = argv[i + 1];
      if (nextVal !== undefined) {
        outDir = nextVal;
        i += 1;
      }
    }
  }
  return { model, outDir };
}

async function downloadFile(url: string, dest: string): Promise<string> {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Échec téléchargement (${String(res.status)}) : ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(dest, buf);
  return createHash('sha256').update(buf).digest('hex');
}

async function main(): Promise<void> {
  const { model, outDir } = parseArgs(process.argv.slice(2));
  const absOut = resolve(outDir);
  await mkdir(absOut, { recursive: true });

  const specs = PROFILE_SPECS[model];
  const checksums: string[] = [];

  process.stdout.write(`Téléchargement du profil OCR "${model}" dans ${absOut}...\n`);
  for (const spec of specs) {
    process.stdout.write(`  - ${spec.localName}... `);
    const dest = join(absOut, spec.localName);
    const sha = await downloadFile(spec.url, dest);
    checksums.push(`${sha}  ${spec.localName}`);
    process.stdout.write(`OK (${sha.slice(0, 12)})\n`);
  }

  const localWasm = resolve('node_modules/onnxruntime-web/dist', OCR_WASM_FILENAME);
  if (existsSync(localWasm)) {
    const destWasm = join(absOut, OCR_WASM_FILENAME);
    await copyFile(localWasm, destWasm);
    const wasmData = await import('node:fs/promises').then((fs) => fs.readFile(destWasm));
    const sha = createHash('sha256').update(wasmData).digest('hex');
    checksums.push(`${sha}  ${OCR_WASM_FILENAME}`);
    process.stdout.write(`  - ${OCR_WASM_FILENAME} (copié depuis node_modules)... OK\n`);
  } else {
    process.stdout.write(
      `  ! ${OCR_WASM_FILENAME} absent de node_modules (lancez npm ci ou copiez-le manuellement).\n`,
    );
  }

  await writeFile(join(absOut, 'SHA256SUMS.txt'), `${checksums.join('\n')}\n`, 'utf8');
  process.stdout.write(`Terminé. Liez ce dossier dans Occulter -> Document / OCR -> Tiny OCR…\n`);
}

void main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
