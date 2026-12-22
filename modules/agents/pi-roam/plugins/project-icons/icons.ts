export const icons = [
  "🚀", "🛰️", "🪐", "🌙", "☀️", "🌈", "⚡", "🔥", "❄️", "🌊",
  "🦊", "🐳", "🐙", "🐝", "🦆", "🐢", "🦀", "🐈", "🦉", "🦋",
  "🌱", "🌵", "🌲", "🍄", "🌻", "🍎", "🍋", "🥑", "🍕", "☕",
  "💻", "🤖", "🔧", "🧰", "⚙️", "🧪", "🔬", "💡", "📦", "🔒",
  "🎨", "🎧", "🎮", "🎲", "🧩", "🎯", "📷", "🎬", "🎸", "💎",
  "📚", "📝", "📊", "🗺️", "🧭", "🏠", "⛵", "🚲", "🏔️", "⭐",
];


const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// One visible grapheme, not one code point: allow flags, joined emoji and skin tones.
export function parseIcon(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 64) return;
  const icon = value.trim();
  if (!/[\p{S}\p{L}\p{N}\p{P}]/u.test(icon) || /[\p{Cc}\p{Bidi_Control}]/u.test(icon)) return;
  if (Array.from(segmenter.segment(icon)).length === 1) return icon;
}

export const PNG = "data:image/png;base64,";
export const MAX_BYTES = 2 * 1024 * 1024;

// v1 records are emoji strings. Keep those, and never accept a URL from storage.
export function parseChoice(value: unknown): string | null | undefined {
  if (value === null) return value;
  if (typeof value === "string" && value.length < 65536 && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(value)) return value;
  return parseIcon(value);
}


export function monogram(name: string) {
  const normalized = name.normalize("NFKC").trim();
  const words = normalized.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
  const glyphs = (text: string) => Array.from(segmenter.segment(text), item => item.segment);
  const first = glyphs(words[0] ?? "PR");
  const second = first.slice(1).find(x => /\p{N}/u.test(x)) ??
    (words.length > 1 ? glyphs(words.at(-1)!)[0] : first.at(-1));
  const pair = /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u.test(first[0]) ||
    (words.length === 1 && first.length === 1) ? [first[0]] : [first[0], second!];
  let tone = 0;
  for (const char of normalized.toLowerCase()) tone = (tone * 31 + char.codePointAt(0)!) % 18;
  return { text: pair.map(x => glyphs(x.toUpperCase())[0]).join(""), hue: tone * 20 };
}
