// The rules for a plugin's `pictures` folder (scripts/<plugin>/pictures), which Kolahal shows in Get plugins: names, sizes,
// and sample.json, which says how to fill the plugin for them. check.mjs checks the folder with them, and pictures.mjs what
// the phone sends. Kolahal has the same names and limits (script/PluginPictures.kt in the app's repository).
import { WIDGET_SIZES } from './rules.mjs';

/** What a picture can show, in the order Kolahal shows them, and how many of each a plugin can have. */
export const KINDS = { page: 3, widget: 3, command: 2 };
export const PICTURE_BYTES = 150 * 1024;
export const PICTURES_BYTES = 600 * 1024;
export const PICTURE_WIDTH = 1080;
export const PICTURE_HEIGHT = 2400;
export const SAMPLE = 'sample.json';

/** Every name a picture can have, in order: page-1.webp to command-2.webp. */
export const PICTURE_NAMES = Object.entries(KINDS).flatMap(([kind, most]) => Array.from({ length: most }, (_, i) => `${kind}-${i + 1}.webp`));

/** The width and height in the header of a WebP file (lossy, lossless or extended), or null when [bytes] isn't a whole one. */
export function webpSize(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (at) => b.toString('latin1', at, at + 4);
  if (b.length < 20 || word(0) !== 'RIFF' || word(8) !== 'WEBP') return null;
  const end = 8 + b.readUInt32LE(4);
  if (end > b.length) return null;
  let canvas = null;
  // Each part has a name, a length and as many bytes, made even.
  for (let at = 12; at + 8 <= end;) {
    const name = word(at);
    const size = b.readUInt32LE(at + 4);
    const from = at + 8;
    if (from + size > end) return null;
    if (name === 'VP8 ') {
      // The first frame's tag (its lowest bit is 0 for a whole picture), the start code, then 14 bits for each side.
      if (size < 10 || (b[from] & 1) || b.readUIntBE(from + 3, 3) !== 0x9d012a) return null;
      return canvas ?? sides(b.readUInt16LE(from + 6) & 0x3fff, b.readUInt16LE(from + 8) & 0x3fff);
    }
    if (name === 'VP8L') {
      if (size < 5 || b[from] !== 0x2f) return null;
      const bits = b.readUInt32LE(from + 1);
      if (bits >>> 29) return null;
      return canvas ?? sides((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (name === 'ANMF' && canvas) return canvas;
    if (name === 'VP8X') {
      if (size < 10 || at !== 12) return null;
      canvas = sides(b.readUIntLE(from + 4, 3) + 1, b.readUIntLE(from + 7, 3) + 1);
    }
    at = from + size + (size & 1);
  }
  return null;
}

const sides = (width, height) => (width && height ? { width, height } : null);

const kb = (bytes) => `${Math.ceil(bytes / 1024)} KB`;

/**
 * What is wrong with the files of a `pictures` folder ([files]: bytes by name), each a sentence that says what to do, and its
 * pictures in order, with their sizes.
 */
export function checkPictures(files) {
  const problems = [];
  const pictures = [];
  const at = (name) => `pictures/${name}`;
  for (const name of Object.keys(files).sort()) {
    if (name === SAMPLE) problems.push(...sampleIssues(files[name]).map((p) => `${at(SAMPLE)}: ${p}`));
    else if (!PICTURE_NAMES.includes(name)) {
      const kind = /^(page|widget|command)-[0-9]+\.webp$/.exec(name)?.[1];
      problems.push(kind
        ? `${at(name)}: a plugin has at most ${KINDS[kind]} pictures of a ${kind}. Name them ${kind}-1.webp to ${kind}-${KINDS[kind]}.webp`
        : `${at(name)}: only ${SAMPLE} and pictures named page-1.webp, widget-1.webp or command-1.webp go there. Rename it or take it away`);
    }
  }
  const names = PICTURE_NAMES.filter((name) => Object.hasOwn(files, name));
  for (const name of names) {
    const [, kind, number] = /^([a-z]+)-(\d)/.exec(name);
    const before = `${kind}-${number - 1}.webp`;
    if (number > 1 && !names.includes(before)) problems.push(`${at(name)}: there is no ${before}. Number the pictures of a ${kind} from 1, without gaps`);
    const bytes = files[name];
    if (bytes.length > PICTURE_BYTES) problems.push(`${at(name)}: it is ${kb(bytes.length)}. Make it ${kb(PICTURE_BYTES)} or less`);
    const size = webpSize(bytes);
    if (!size) {
      problems.push(`${at(name)}: it isn't a whole WebP picture. Save it as WebP, as another format with this name doesn't work`);
      continue;
    }
    if (size.width > PICTURE_WIDTH || size.height > PICTURE_HEIGHT) {
      problems.push(`${at(name)}: it is ${size.width} x ${size.height} pixels. Make it ${PICTURE_WIDTH} x ${PICTURE_HEIGHT} or smaller`);
    }
    pictures.push({ name, ...size });
  }
  const all = names.reduce((sum, name) => sum + files[name].length, 0);
  if (all > PICTURES_BYTES) problems.push(`pictures: they are ${kb(all)} together. Make them ${kb(PICTURES_BYTES)} or less, or leave one out`);
  return { problems, pictures };
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v) => typeof v === 'string';
const isLine = (v) => isText(v) && v.trim() !== '' && !/[\r\n]/.test(v);
const texts = (v) => Array.isArray(v) && v.every(isText);

/** Each key of sample.json: whether its value has the right shape, and that shape in words. */
const SAMPLE_KEYS = {
  options: [(v) => isObject(v) && Object.values(v).every((x) => ['string', 'number', 'boolean'].includes(typeof x)),
    'an object with a value for each option, such as {"goal": "8"}'],
  store: [isObject, 'an object with a value for each key of the store, such as {"key": "text"}'],
  db: [texts, 'a list of statements, such as ["INSERT …"]'],
  forms: [(v) => Array.isArray(v) && v.every((f) => isObject(f) && isText(f.args) && isObject(f.form) && Object.keys(f).length === 2),
    'a list of filled forms, each {"args": "words", "form": {"field": "value"}}'],
  commands: [texts, 'a list of what is typed after the plugin\'s name, such as ["add Floss"]'],
  pages: [(v) => texts(v) && v.length <= KINDS.page, `a list of the words each page is opened with, ${KINDS.page} at most, such as ["", "stats"]`],
  command: [(v) => isLine(v) || (Array.isArray(v) && v.length >= 1 && v.length <= KINDS.command && v.every(isLine)),
    `a typed line, or a list of 1 or ${KINDS.command} of them`],
  widgets: [(v) => Array.isArray(v) && v.length >= 1 && v.length <= 2 && v.every((s) => WIDGET_SIZES.includes(s)),
    `a list of 1 or 2 sizes out of ${WIDGET_SIZES.join(', ')}, such as ["4x2", "2x2"]`],
};

/** What is wrong with a sample.json of [bytes], each a sentence that says what to do. */
export function sampleIssues(bytes) {
  const text = Buffer.from(bytes).toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(Buffer.from(bytes))) return ['it isn\'t UTF-8 text. Save it as UTF-8'];
  let sample;
  try { sample = JSON.parse(text); } catch (e) {
    return [`it isn't valid JSON. Correct it: ${e.message.replace(/\s+/g, ' ')}`];
  }
  const keys = Object.keys(SAMPLE_KEYS);
  if (!isObject(sample)) return [`it has to be an object, {…}, with any of ${keys.join(', ')}`];
  return Object.entries(sample).flatMap(([key, v]) => {
    if (!Object.hasOwn(SAMPLE_KEYS, key)) return [`Kolahal knows no key "${key}". Use ${keys.join(', ')}`];
    const [fits, shape] = SAMPLE_KEYS[key];
    return fits(v) ? [] : [`"${key}" has to be ${shape}`];
  });
}
