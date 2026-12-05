/**
 * Encodeur autonome de `tokenizer.json` (format Hugging Face `tokenizers`).
 *
 * Zero dependance npm, zero `fetch()`, offsets exacts sur la chaine source
 * d'origine. Prend en charge les trois familles utilisees par les modeles NER
 * multilingues ONNX :
 *  - `WordPiece` (mBERT, CamemBERT/BERT) ;
 *  - `BPE` (ModernBERT / mmBERT `nym-pii-multilingual`, RoBERTa) avec
 *    pre-tokenisation `Metaspace` (`▁`) ou `ByteLevel` (`Ġ`) ;
 *  - `Unigram` (SentencePiece / XLM-RoBERTa / mmBERT) par programmation
 *    dynamique (Viterbi).
 */

export type OffsetSpan = readonly [number, number];

export interface TokenizedChunk {
  readonly inputIds: BigInt64Array;
  readonly attentionMask: BigInt64Array;
  /** Offset `[start, end]` dans le texte source ; `[0, 0]` pour les jetons speciaux. */
  readonly offsets: readonly OffsetSpan[];
  /** Nombre de jetons de contenu en debut de fenetre appartenant au recouvrement. */
  readonly overlapPrefix: number;
}

type ModelKind = 'WordPiece' | 'BPE' | 'Unigram';

interface ParsedTokenizer {
  readonly kind: ModelKind;
  readonly vocab: ReadonlyMap<string, number>;
  readonly unigramScores: ReadonlyMap<string, number>;
  readonly bpeRanks: ReadonlyMap<string, number>;
  readonly continuingSubwordPrefix: string;
  readonly unkId: number;
  readonly clsId: number | null;
  readonly sepId: number | null;
  readonly lowercase: boolean;
  readonly stripAccents: boolean;
  readonly metaspaceReplacement: string | null;
  readonly byteLevel: boolean;
  readonly maxInputCharsPerWord: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readSpecialId(
  vocab: ReadonlyMap<string, number>,
  added: ReadonlyMap<string, number>,
  candidates: readonly string[],
): number | null {
  for (const token of candidates) {
    const id = vocab.get(token) ?? added.get(token);
    if (id !== undefined) return id;
  }
  return null;
}

/** Table ByteLevel GPT-2 / RoBERTa / ModernBERT (octet -> caractere Unicode). */
const BYTE_TO_UNICODE: readonly string[] = (() => {
  const bs: number[] = [];
  for (let b = 33; b <= 126; b += 1) bs.push(b);
  for (let b = 161; b <= 172; b += 1) bs.push(b);
  for (let b = 174; b <= 255; b += 1) bs.push(b);
  const cs = [...bs];
  let n = 0;
  for (let b = 0; b < 256; b += 1) {
    if (!bs.includes(b)) {
      bs.push(b);
      cs.push(256 + n);
      n += 1;
    }
  }
  const table = new Array<string>(256);
  for (let i = 0; i < bs.length; i += 1) {
    const byteIndex = bs[i];
    const codePoint = cs[i];
    if (byteIndex !== undefined && codePoint !== undefined) {
      table[byteIndex] = String.fromCodePoint(codePoint);
    }
  }
  return table;
})();

const UTF8_ENCODER = new TextEncoder();

function toByteLevel(text: string): string {
  const bytes = UTF8_ENCODER.encode(text);
  let out = '';
  for (const b of bytes) {
    out += BYTE_TO_UNICODE[b] ?? '';
  }
  return out;
}

function inspectNormalizer(raw: unknown): {
  readonly lowercase: boolean;
  readonly stripAccents: boolean;
} {
  if (!isRecord(raw)) return { lowercase: false, stripAccents: false };
  const type = raw['type'];
  if (type === 'BertNormalizer') {
    const lowercase = raw['lowercase'] === true;
    const stripAccents =
      typeof raw['strip_accents'] === 'boolean' ? raw['strip_accents'] : lowercase;
    return { lowercase, stripAccents };
  }
  if (type === 'Lowercase') return { lowercase: true, stripAccents: false };
  if (type === 'StripAccents') return { lowercase: false, stripAccents: true };
  if (type === 'Sequence' && Array.isArray(raw['normalizers'])) {
    let lowercase = false;
    let stripAccents = false;
    for (const child of raw['normalizers']) {
      const sub = inspectNormalizer(child);
      if (sub.lowercase) lowercase = true;
      if (sub.stripAccents) stripAccents = true;
    }
    return { lowercase, stripAccents };
  }
  return { lowercase: false, stripAccents: false };
}

function inspectPreTokenizer(raw: unknown): {
  readonly metaspaceReplacement: string | null;
  readonly byteLevel: boolean;
} {
  if (!isRecord(raw)) return { metaspaceReplacement: null, byteLevel: false };
  const type = raw['type'];
  if (type === 'Metaspace') {
    const rep = typeof raw['replacement'] === 'string' ? raw['replacement'] : '\u2581';
    return { metaspaceReplacement: rep, byteLevel: false };
  }
  if (type === 'ByteLevel') {
    return { metaspaceReplacement: null, byteLevel: true };
  }
  if (type === 'Sequence' && Array.isArray(raw['pretokenizers'])) {
    let metaspaceReplacement: string | null = null;
    let byteLevel = false;
    for (const child of raw['pretokenizers']) {
      const sub = inspectPreTokenizer(child);
      if (sub.metaspaceReplacement !== null) metaspaceReplacement = sub.metaspaceReplacement;
      if (sub.byteLevel) byteLevel = true;
    }
    return { metaspaceReplacement, byteLevel };
  }
  return { metaspaceReplacement: null, byteLevel: false };
}

/** Charge un `tokenizer.json` (et optionnellement `config.json` pour les IDs speciaux). */
export function parseTokenizerJson(
  tokenizerJsonText: string,
  configJson?: Record<string, unknown>,
): HfTokenizer {
  const raw: unknown = JSON.parse(tokenizerJsonText);
  if (!isRecord(raw) || !isRecord(raw['model'])) {
    throw new Error('tokenizer.json invalide : section "model" absente.');
  }

  const model = raw['model'];
  const rawType = model['type'];
  const vocab = new Map<string, number>();
  const unigramScores = new Map<string, number>();
  const bpeRanks = new Map<string, number>();

  const added = new Map<string, number>();
  if (Array.isArray(raw['added_tokens'])) {
    for (const item of raw['added_tokens']) {
      if (isRecord(item) && typeof item['content'] === 'string' && typeof item['id'] === 'number') {
        added.set(item['content'], item['id']);
      }
    }
  }

  let kind: ModelKind;
  if (rawType === 'Unigram' || Array.isArray(model['vocab'])) {
    kind = 'Unigram';
    const rawVocab = model['vocab'];
    if (!Array.isArray(rawVocab)) {
      throw new Error('tokenizer.json Unigram : vocabulaire absent.');
    }
    for (let i = 0; i < rawVocab.length; i += 1) {
      const entry: unknown = rawVocab[i];
      if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'number') {
        vocab.set(entry[0], i);
        unigramScores.set(entry[0], entry[1]);
      }
    }
  } else if (rawType === 'BPE' || Array.isArray(model['merges'])) {
    kind = 'BPE';
    const rawVocab = model['vocab'];
    if (!isRecord(rawVocab)) {
      throw new Error('tokenizer.json BPE : vocabulaire absent.');
    }
    for (const [tok, id] of Object.entries(rawVocab)) {
      if (typeof id === 'number') vocab.set(tok, id);
    }
    const rawMerges = model['merges'];
    if (Array.isArray(rawMerges)) {
      for (let i = 0; i < rawMerges.length; i += 1) {
        const entry: unknown = rawMerges[i];
        if (typeof entry === 'string') {
          bpeRanks.set(entry, i);
        } else if (
          Array.isArray(entry) &&
          typeof entry[0] === 'string' &&
          typeof entry[1] === 'string'
        ) {
          bpeRanks.set(`${entry[0]} ${entry[1]}`, i);
        }
      }
    }
  } else {
    kind = 'WordPiece';
    const rawVocab = model['vocab'];
    if (!isRecord(rawVocab)) {
      throw new Error('tokenizer.json WordPiece : vocabulaire absent.');
    }
    for (const [tok, id] of Object.entries(rawVocab)) {
      if (typeof id === 'number') vocab.set(tok, id);
    }
  }

  for (const [tok, id] of added) {
    if (!vocab.has(tok)) vocab.set(tok, id);
  }

  const unkToken =
    typeof model['unk_token'] === 'string'
      ? model['unk_token']
      : typeof model['unk_id'] === 'number'
        ? null
        : '[UNK]';
  const unkId =
    typeof model['unk_id'] === 'number'
      ? model['unk_id']
      : (unkToken !== null ? vocab.get(unkToken) : undefined) ??
        readSpecialId(vocab, added, ['[UNK]', '<unk>', '<UNK>']) ??
        0;

  const clsFromConfig =
    typeof configJson?.['cls_token_id'] === 'number'
      ? configJson['cls_token_id']
      : typeof configJson?.['bos_token_id'] === 'number'
        ? configJson['bos_token_id']
        : null;
  const sepFromConfig =
    typeof configJson?.['sep_token_id'] === 'number'
      ? configJson['sep_token_id']
      : typeof configJson?.['eos_token_id'] === 'number'
        ? configJson['eos_token_id']
        : null;

  const clsId =
    clsFromConfig ?? readSpecialId(vocab, added, ['[CLS]', '<bos>', '<s>']);
  const sepId =
    sepFromConfig ?? readSpecialId(vocab, added, ['[SEP]', '<eos>', '</s>']);

  const { lowercase, stripAccents } = inspectNormalizer(raw['normalizer']);
  const preTok = inspectPreTokenizer(raw['pre_tokenizer']);

  // Fallback Metaspace si le vocabulaire contient le prefixe SentencePiece `▁`.
  let metaspaceReplacement = preTok.metaspaceReplacement;
  if (metaspaceReplacement === null && !preTok.byteLevel && kind !== 'WordPiece') {
    for (const key of vocab.keys()) {
      if (key.startsWith('\u2581') && key.length > 1) {
        metaspaceReplacement = '\u2581';
        break;
      }
    }
  }

  const continuingSubwordPrefix =
    typeof model['continuing_subword_prefix'] === 'string'
      ? model['continuing_subword_prefix']
      : '##';
  const maxInputCharsPerWord =
    typeof model['max_input_chars_per_word'] === 'number'
      ? model['max_input_chars_per_word']
      : 100;

  return new HfTokenizer({
    kind,
    vocab,
    unigramScores,
    bpeRanks,
    continuingSubwordPrefix,
    unkId,
    clsId,
    sepId,
    lowercase,
    stripAccents,
    metaspaceReplacement,
    byteLevel: preTok.byteLevel,
    maxInputCharsPerWord,
  });
}

interface WordPieceSpan {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly precededBySpace: boolean;
}

const PUNCT_RE = /[\p{P}\p{S}]/u;
const SPACE_RE = /\s/u;

/** Decoupe en mots + ponctuation avec offsets exacts sur la chaine source. */
function preTokenizeWords(text: string): WordPieceSpan[] {
  const spans: WordPieceSpan[] = [];
  let i = 0;
  let hadSpace = true;

  while (i < text.length) {
    const ch = text[i] ?? '';
    if (SPACE_RE.test(ch)) {
      hadSpace = true;
      i += 1;
      continue;
    }
    if (PUNCT_RE.test(ch)) {
      spans.push({ text: ch, start: i, end: i + 1, precededBySpace: hadSpace });
      hadSpace = false;
      i += 1;
      continue;
    }
    const start = i;
    while (i < text.length) {
      const c = text[i] ?? '';
      if (SPACE_RE.test(c) || PUNCT_RE.test(c)) break;
      i += 1;
    }
    spans.push({ text: text.slice(start, i), start, end: i, precededBySpace: hadSpace });
    hadSpace = false;
  }

  return spans;
}

interface RawToken {
  readonly id: number;
  readonly start: number;
  readonly end: number;
}

export class HfTokenizer {
  readonly #cfg: ParsedTokenizer;

  constructor(cfg: ParsedTokenizer) {
    this.#cfg = cfg;
  }

  get kind(): ModelKind {
    return this.#cfg.kind;
  }

  #normalizeToken(word: string): string {
    let out = word;
    if (this.#cfg.lowercase) out = out.toLocaleLowerCase();
    if (this.#cfg.stripAccents) {
      out = out.normalize('NFD').replace(/[\u0300-\u036f]/gu, '');
    }
    return out;
  }

  #encodeWordPiece(span: WordPieceSpan): RawToken[] {
    const norm = this.#normalizeToken(span.text);
    if (norm.length === 0 || norm.length > this.#cfg.maxInputCharsPerWord) {
      return [{ id: this.#cfg.unkId, start: span.start, end: span.end }];
    }

    const out: RawToken[] = [];
    let pos = 0;
    while (pos < norm.length) {
      let end = norm.length;
      let matchedId: number | undefined;
      while (pos < end) {
        const sub = pos === 0
          ? norm.slice(pos, end)
          : `${this.#cfg.continuingSubwordPrefix}${norm.slice(pos, end)}`;
        const id = this.#cfg.vocab.get(sub);
        if (id !== undefined) {
          matchedId = id;
          break;
        }
        end -= 1;
      }
      if (matchedId === undefined) {
        return [{ id: this.#cfg.unkId, start: span.start, end: span.end }];
      }
      // Approximation proportionnelle si la normalisation a change la longueur.
      const ratio = norm.length === span.text.length ? 1 : span.text.length / norm.length;
      const srcStart = span.start + Math.min(span.text.length, Math.floor(pos * ratio));
      const srcEnd = span.start + Math.min(span.text.length, Math.ceil(end * ratio));
      out.push({ id: matchedId, start: srcStart, end: Math.max(srcStart, srcEnd) });
      pos = end;
    }
    return out;
  }

  #bpeMerge(pieces: string[]): string[] {
    let symbols = [...pieces];
    while (symbols.length > 1) {
      let bestRank = Number.POSITIVE_INFINITY;
      let bestIdx = -1;
      for (let i = 0; i < symbols.length - 1; i += 1) {
        const pair = `${symbols[i] ?? ''} ${symbols[i + 1] ?? ''}`;
        const rank = this.#cfg.bpeRanks.get(pair);
        if (rank !== undefined && rank < bestRank) {
          bestRank = rank;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;
      const merged = `${symbols[bestIdx] ?? ''}${symbols[bestIdx + 1] ?? ''}`;
      symbols = [
        ...symbols.slice(0, bestIdx),
        merged,
        ...symbols.slice(bestIdx + 2),
      ];
    }
    return symbols;
  }

  #encodeBpe(span: WordPieceSpan): RawToken[] {
    const norm = this.#normalizeToken(span.text);
    const meta = this.#cfg.metaspaceReplacement;
    let prepared: string;
    if (this.#cfg.byteLevel) {
      prepared = toByteLevel(span.precededBySpace ? ` ${norm}` : norm);
    } else if (meta !== null) {
      prepared = span.precededBySpace ? `${meta}${norm}` : norm;
    } else {
      prepared = norm;
    }

    const chars = Array.from(prepared);
    const merged = this.#bpeMerge(chars);
    const out: RawToken[] = [];

    // Reprojection des longueurs vers la tranche source.
    const cleanLen = (piece: string): number => {
      if (meta !== null && piece.startsWith(meta)) return piece.length - meta.length;
      if (this.#cfg.byteLevel && piece.startsWith('\u0120')) return piece.length - 1;
      return piece.length;
    };

    let consumed = 0;
    const totalClean = Math.max(1, merged.reduce((sum, p) => sum + cleanLen(p), 0));
    for (const piece of merged) {
      const id = this.#cfg.vocab.get(piece) ?? this.#cfg.unkId;
      const len = cleanLen(piece);
      const start = span.start + Math.floor((consumed / totalClean) * span.text.length);
      consumed += len;
      const end = span.start + Math.ceil((consumed / totalClean) * span.text.length);
      out.push({ id, start, end: Math.min(span.end, Math.max(start, end)) });
    }
    return out;
  }

  #encodeUnigram(span: WordPieceSpan): RawToken[] {
    const norm = this.#normalizeToken(span.text);
    const meta = this.#cfg.metaspaceReplacement ?? '\u2581';
    const prepared = span.precededBySpace ? `${meta}${norm}` : norm;
    const n = prepared.length;

    const bestScore = new Array<number>(n + 1).fill(Number.NEGATIVE_INFINITY);
    const bestPrev = new Array<number>(n + 1).fill(-1);
    bestScore[0] = 0;

    for (let i = 0; i < n; i += 1) {
      const cur = bestScore[i] ?? Number.NEGATIVE_INFINITY;
      if (!Number.isFinite(cur)) continue;
      let found = false;
      const maxEnd = Math.min(n, i + 32);
      for (let j = i + 1; j <= maxEnd; j += 1) {
        const piece = prepared.slice(i, j);
        const score = this.#cfg.unigramScores.get(piece);
        if (score !== undefined) {
          found = true;
          const cand = cur + score;
          if (cand > (bestScore[j] ?? Number.NEGATIVE_INFINITY)) {
            bestScore[j] = cand;
            bestPrev[j] = i;
          }
        }
      }
      if (!found) {
        const fallback = cur - 20;
        if (fallback > (bestScore[i + 1] ?? Number.NEGATIVE_INFINITY)) {
          bestScore[i + 1] = fallback;
          bestPrev[i + 1] = i;
        }
      }
    }

    const pieces: string[] = [];
    let pos = n;
    while (pos > 0) {
      const prev = bestPrev[pos] ?? pos - 1;
      const safePrev = prev < 0 ? pos - 1 : prev;
      pieces.push(prepared.slice(safePrev, pos));
      pos = safePrev;
    }
    pieces.reverse();

    const stripMetaLen = (p: string): number =>
      p.startsWith(meta) ? p.length - meta.length : p.length;
    const totalClean = Math.max(1, pieces.reduce((s, p) => s + stripMetaLen(p), 0));

    const out: RawToken[] = [];
    let consumed = 0;
    for (const piece of pieces) {
      const id = this.#cfg.vocab.get(piece) ?? this.#cfg.unkId;
      const len = stripMetaLen(piece);
      const start = span.start + Math.floor((consumed / totalClean) * span.text.length);
      consumed += len;
      const end = span.start + Math.ceil((consumed / totalClean) * span.text.length);
      out.push({ id, start, end: Math.min(span.end, Math.max(start, end)) });
    }
    return out;
  }

  /**
   * Encode un texte complet en un ou plusieurs troncons bornes (fenetre
   * glissante avec recouvrement) prets pour ONNX Runtime.
   */
  encode(
    text: string,
    options: { readonly maxLength?: number; readonly stride?: number } = {},
  ): readonly TokenizedChunk[] {
    const maxLength = Math.max(16, options.maxLength ?? 512);
    const stride = Math.max(0, Math.min(options.stride ?? 64, Math.floor(maxLength / 3)));

    const words = preTokenizeWords(text);
    const tokens: RawToken[] = [];
    for (const word of words) {
      if (this.#cfg.kind === 'WordPiece') {
        tokens.push(...this.#encodeWordPiece(word));
      } else if (this.#cfg.kind === 'BPE') {
        tokens.push(...this.#encodeBpe(word));
      } else {
        tokens.push(...this.#encodeUnigram(word));
      }
    }

    const specialCount = (this.#cfg.clsId !== null ? 1 : 0) + (this.#cfg.sepId !== null ? 1 : 0);
    const bodyMax = Math.max(8, maxLength - specialCount);

    if (tokens.length === 0) {
      return [];
    }

    const chunks: TokenizedChunk[] = [];
    let startIdx = 0;

    while (startIdx < tokens.length) {
      const endIdx = Math.min(tokens.length, startIdx + bodyMax);
      const slice = tokens.slice(startIdx, endIdx);

      const ids: bigint[] = [];
      const offsets: OffsetSpan[] = [];

      if (this.#cfg.clsId !== null) {
        ids.push(BigInt(this.#cfg.clsId));
        offsets.push([0, 0]);
      }
      for (const tok of slice) {
        ids.push(BigInt(tok.id));
        offsets.push([tok.start, tok.end]);
      }
      if (this.#cfg.sepId !== null) {
        ids.push(BigInt(this.#cfg.sepId));
        offsets.push([0, 0]);
      }

      const inputIds = BigInt64Array.from(ids);
      const attentionMask = new BigInt64Array(ids.length).fill(1n);
      chunks.push({
        inputIds,
        attentionMask,
        offsets,
        overlapPrefix: startIdx === 0 ? 0 : Math.min(stride, slice.length),
      });

      if (endIdx >= tokens.length) break;
      startIdx = Math.max(startIdx + 1, endIdx - stride);
    }

    return chunks;
  }
}
