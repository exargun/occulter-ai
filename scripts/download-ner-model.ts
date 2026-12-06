/**
 * Script CLI Apache 2.0 pour preparer un dossier modele NER local 100 % hors
 * ligne, pret a etre lie dans Occulter sans jamais assouplir `connect-src 'none'`.
 *
 * Usage :
 *   npm run ner:download -- nym-q4 ./ner-nym-q4
 *   npm run ner:download -- mbert-q8 ./ner-mbert-q8
 *
 * Ce script :
 *  1. telecharge les fichiers du modele ouvert choisi depuis Hugging Face ;
 *  2. copie le binaire WASM exact de `onnxruntime-web` depuis `node_modules/` ;
 *  3. calcule les empreintes SHA-256 et ecrit `occulter-ner-manifest.json`.
 */

import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

interface DownloadTarget {
  readonly id: 'nym-q4' | 'mbert-q8';
  readonly repo: string;
  readonly license: string;
  readonly files: readonly { readonly remote: string; readonly local: string }[];
}

const TARGETS: Readonly<Record<string, DownloadTarget>> = {
  'nym-q4': {
    id: 'nym-q4',
    repo: 'onnx-community/nym-pii-multilingual-ONNX',
    license: 'MIT',
    files: [
      { remote: 'config.json', local: 'config.json' },
      { remote: 'tokenizer.json', local: 'tokenizer.json' },
      { remote: 'onnx/model_q4.onnx', local: 'model_q4.onnx' },
      { remote: 'onnx/model_q4.onnx_data', local: 'model_q4.onnx_data' },
    ],
  },
  'mbert-q8': {
    id: 'mbert-q8',
    repo: 'onnx-community/bert-base-multilingual-cased-ner-hrl-ONNX',
    license: 'Apache-2.0',
    files: [
      { remote: 'config.json', local: 'config.json' },
      { remote: 'tokenizer.json', local: 'tokenizer.json' },
      { remote: 'onnx/model_quantized.onnx', local: 'model_quantized.onnx' },
    ],
  },
};

const WASM_NAME = 'ort-wasm-simd-threaded.asyncify.wasm';

function sha256File(path: string): string {
  const hash = createHash('sha256');
  hash.update(readFileSync(path));
  return hash.digest('hex');
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  mkdirSync(dirname(destPath), { recursive: true });
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || response.body === null) {
    throw new Error(`HTTP ${String(response.status)} sur ${url}`);
  }
  const nodeStream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
  await pipeline(nodeStream, createWriteStream(destPath));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const profileId = args[0] ?? 'nym-q4';
  const target = TARGETS[profileId];

  if (target === undefined) {
    process.stderr.write(
      `Profil inconnu : "${profileId}". Profils disponibles : ${Object.keys(TARGETS).join(', ')}.\n`,
    );
    process.exit(1);
  }

  const outDir = resolve(process.cwd(), args[1] ?? `./ner-model-${target.id}`);
  mkdirSync(outDir, { recursive: true });

  const wasmSrc = resolve(process.cwd(), 'node_modules', 'onnxruntime-web', 'dist', WASM_NAME);
  if (!existsSync(wasmSrc)) {
    process.stderr.write(
      `Binaire WASM introuvable (${wasmSrc}). Lancez d'abord \`npm ci\`.\n`,
    );
    process.exit(1);
  }

  process.stdout.write(`Préparation du pack NER "${target.id}" (${target.repo}) dans ${outDir}\n`);

  const manifestFiles: Record<string, string> = {};

  for (const item of target.files) {
    const url = `https://huggingface.co/${target.repo}/resolve/main/${item.remote}`;
    const dest = join(outDir, item.local);
    process.stdout.write(`  - téléchargement de ${item.remote}...\n`);
    await downloadFile(url, dest);
    manifestFiles[item.local] = sha256File(dest);
  }

  const wasmDest = join(outDir, WASM_NAME);
  copyFileSync(wasmSrc, wasmDest);
  manifestFiles[WASM_NAME] = sha256File(wasmDest);

  const manifest = {
    format: 'occulter.ner.pack',
    version: 1,
    profile: target.id,
    repository: target.repo,
    license: target.license,
    generatedAt: new Date().toISOString(),
    sha256: manifestFiles,
  };

  writeFileSync(
    join(outDir, 'occulter-ner-manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );

  process.stdout.write(
    `\nPack NER prêt dans ${outDir}\nDans Occulter : ouvrez « NER local » puis cliquez « Lier un dossier modèle… ».\n`,
  );
}

main().catch((err: unknown) => {
  process.stderr.write(`Échec : ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
