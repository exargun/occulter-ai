/**
 * Utilitaire CLI pour valider et chiffrer un fichier de referentiel RSSI
 * (`occulter.reference` v1 -> enveloppe `occulter.reference.vault` v1).
 *
 * Usage :
 *   npm run reference:seal -- <entree.json> <sortie.json>
 *   npm run reference:seal -- <entree.json> <sortie.json> --phrase
 *
 * En mode `--phrase`, la phrase de passe est lue depuis la variable
 * d'environnement `OCCULTER_REFERENCE_PASSPHRASE` afin de ne jamais figurer
 * dans l'historique du shell ni dans la liste des processus.
 *
 * En mode par defaut (`aleatoire`), une cle de 256 bits rendue en base 32
 * lisible est generee et affichee sur stdout pour transmission par canal sur.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseReference } from '../src/core/reference.ts';
import { sealReference, type ReferenceEnvelope } from '../src/core/reference-envelope.ts';

export type SealCliOptions =
  | { readonly mode: 'aleatoire' }
  | { readonly mode: 'phrase'; readonly passphrase: string };

export type SealFileOutcome =
  | {
      readonly ok: true;
      readonly envelope: ReferenceEnvelope;
      readonly key: string | null;
      readonly organisation: string;
      readonly rulesCount: number;
    }
  | { readonly ok: false; readonly reasons: readonly string[] };

/** Valide un referentiel en clair puis le scelle dans une enveloppe AES-GCM. */
export async function sealReferenceContent(
  clearJson: string,
  options: SealCliOptions,
): Promise<SealFileOutcome> {
  if (options.mode === 'phrase' && options.passphrase.trim() === '') {
    return {
      ok: false,
      reasons: ['Phrase de passe absente : définir OCCULTER_REFERENCE_PASSPHRASE.'],
    };
  }

  const rawBytes = new TextEncoder().encode(clearJson).byteLength;
  const parsed = parseReference(clearJson, rawBytes);
  if (!parsed.ok) {
    return { ok: false, reasons: parsed.reasons };
  }

  const sealed = await sealReference(clearJson, options);
  return {
    ok: true,
    envelope: sealed.envelope,
    key: sealed.key,
    organisation: parsed.reference.organisation,
    rulesCount: parsed.reference.regles.length,
  };
}

function usage(): void {
  process.stderr.write(
    'Usage : npm run reference:seal -- <entree.json> <sortie.json> [--phrase]\n' +
      '  Mode par défaut : clé aléatoire 256 bits affichée sur stdout.\n' +
      '  Mode --phrase   : lit la phrase dans OCCULTER_REFERENCE_PASSPHRASE.\n',
  );
}

async function main(argv: readonly string[]): Promise<number> {
  const args = argv.filter((arg) => arg !== '--');
  const usePhrase = args.includes('--phrase');
  const positional = args.filter((arg) => arg !== '--phrase');
  const inputPath = positional[0];
  const outputPath = positional[1];

  if (inputPath === undefined || outputPath === undefined || positional.length > 2) {
    usage();
    return 1;
  }

  let clearJson: string;
  try {
    clearJson = readFileSync(inputPath, 'utf8');
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Lecture impossible (${inputPath}) : ${detail}\n`);
    return 1;
  }

  const options: SealCliOptions = usePhrase
    ? { mode: 'phrase', passphrase: process.env['OCCULTER_REFERENCE_PASSPHRASE'] ?? '' }
    : { mode: 'aleatoire' };

  const outcome = await sealReferenceContent(clearJson, options);
  if (!outcome.ok) {
    process.stderr.write('Référentiel refusé :\n');
    for (const reason of outcome.reasons) {
      process.stderr.write(`  - ${reason}\n`);
    }
    return 1;
  }

  writeFileSync(outputPath, `${JSON.stringify(outcome.envelope, null, 2)}\n`, 'utf8');
  process.stdout.write(
    `Référentiel scellé : ${outcome.organisation} (${String(outcome.rulesCount)} règles) -> ${outputPath}\n`,
  );
  if (outcome.key !== null) {
    process.stdout.write(`Clé aléatoire (à transmettre par canal sûr) :\n${outcome.key}\n`);
  }
  return 0;
}

const isEntrypoint =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (isEntrypoint) {
  const code = await main(process.argv.slice(2));
  process.exit(code);
}
