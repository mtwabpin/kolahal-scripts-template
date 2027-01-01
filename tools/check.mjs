#!/usr/bin/env node
// Checks every script in scripts/ and every shader in shaders/, the way a pull request is checked. With
// `--out <dir>` it also writes what Kolahal reads from GitHub Pages: <dir>/index.json,
// <dir>/scripts/<name>/<file> with the files it brings, its data files and its pictures, and <dir>/shaders/<name>/<name>.agsl.
//
//   node tools/check.mjs            check only
//   node tools/check.mjs --out _site
//
// No dependencies (Node 20 or newer). Lua syntax needs `luac5.4` or `luac`; without one, Lua
// scripts are only checked for syntax on GitHub. Shaders are not compiled: Android has the compiler.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// The rules themselves are in rules.mjs, which Kolahal's website runs too: this file reads the files, checks
// their syntax, and writes what is published.
import { DATA_FILE_BYTES, NAME, RESERVED, byPlace, checkScript, checkShader, normalizeTime, oneLine, packIssues, parseInterval, value } from './rules.mjs';
import { checkPictures } from './picture-rules.mjs';

// The API's names in each language, as Kolahal's website keeps them (site/src/data/api-names.json in the app's
// repository, copied here for this branch's Kolahal): a call that isn't in the API, such as http.gte, is an error.
const API = JSON.parse(readFileSync(new URL('./api-names.json', import.meta.url), 'utf8'));

const luac = ['luac5.4', 'luac'].find((cmd) => {
  try { execFileSync(cmd, ['-v'], { stdio: 'ignore' }); return true; } catch { return false; }
});
// Kolahal runs a JavaScript script as the body of an async function (so it may `return` and `await`).
const AsyncFunction = (async () => {}).constructor;

/** [module]: it is one, which JavaScript runs as the body of a function that isn't async (so it may not `await`). */
function syntaxError(path, lang, code, module = false) {
  if (lang === 'js') {
    try { module ? new Function('module', 'exports', code) : new AsyncFunction(code); return null; } catch (e) { return e.message; }
  }
  if (!luac) return process.env.CI ? 'no luac to check Lua syntax with' : null;
  try { execFileSync(luac, ['-p', path], { stdio: 'pipe' }); return null; } catch (e) {
    return String(e.stderr || e.message).trim().split('\n')[0];
  }
}

/** An issue as check.mjs prints it: its line, with its module's name when it is in one, then its words in one line. */
const said = (x) => `${x.file ? `${x.file}:` : 'line '}${x.line}: ${oneLine(x)}`;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * One data file at [path], [size] bytes, read part by part as it may be large: its SHA-256, and what is wrong with it. A
 * `.jsonl` file is checked line by line. A `.json` file is one value, which Kolahal reads as a list or an object.
 */
function readData(path, size) {
  const hash = createHash('sha256');
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const lines = path.endsWith('.jsonl');
  const file = openSync(path, 'r');
  const buffer = Buffer.alloc(1024 * 1024);
  let text = '';
  let line = 0;
  let problem = null;
  const parse = (value, what) => {
    try {
      const v = JSON.parse(value);
      if (!lines && (v === null || typeof v !== 'object')) problem ??= 'it has to be a list or an object';
    } catch (e) {
      problem ??= `${what}it isn't JSON: ${e.message}`;
    }
  };
  try {
    for (let at = 0; at < size;) {
      const n = readSync(file, buffer, 0, buffer.length, at);
      if (!n) break;
      at += n;
      hash.update(buffer.subarray(0, n));
      if (problem) continue;
      try {
        text += utf8.decode(buffer.subarray(0, n), { stream: at < size });
      } catch {
        problem = 'not UTF-8 text';
        continue;
      }
      if (!lines) continue;
      const parts = text.split('\n');
      text = parts.pop();
      for (const p of parts) {
        line++;
        if (p.trim() && !problem) parse(p, `line ${line}: `);
      }
    }
  } finally {
    closeSync(file);
  }
  if (!problem && (!lines || text.trim())) parse(text, lines ? `line ${line + 1}: ` : '');
  return { sha256: hash.digest('hex'), problem };
}

/** The data files of the plugin [dir], in its data folder, which its setup downloads: what is wrong with them, and their entries in the list. */
function readDataFiles(dir) {
  const folder = `scripts/${dir}/data`;
  const problems = [];
  const warnings = [];
  const entries = (existsSync(folder) ? readdirSync(folder).sort() : []).map((name) => {
    const path = `${folder}/${name}`;
    const size = statSync(path).size;
    // One that is too large is not read: packIssues says so.
    const { sha256, problem } = size > 0 && size <= DATA_FILE_BYTES ? readData(path, size) : { sha256: null, problem: null };
    if (problem) problems.push(`data/${name}: ${problem}`);
    if (size > 50 * 1000 * 1000) warnings.push(`data/${name} is ${Math.round(size / 1e6)} MB: GitHub warns from 50 MB on`);
    return { name, path, size, sha256 };
  });
  return { problems, warnings, entries };
}

/** The files the plugin [dir] brings, in its shaders, web and data folders: what is wrong with them and [code]'s @shaders, @web and @data lines, and their entries in the list. */
function checkPack(dir, code) {
  const folder = `scripts/${dir}/shaders`;
  const names = existsSync(folder) ? readdirSync(folder).sort() : [];
  const problems = names.filter((f) => !f.endsWith('.agsl')).map((f) => `shaders/${f}: only .agsl files go there`);
  const warnings = [];
  const entries = names.filter((f) => f.endsWith('.agsl')).map((f) => {
    const bytes = readFileSync(join(folder, f));
    const name = f.slice(0, -'.agsl'.length);
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) problems.push(`shaders/${f}: not UTF-8 text`);
    const { kolahal, library } = checkShader({ name, code: text, pack: true });
    for (const x of [...kolahal, ...library].sort((a, b) => a.line - b.line)) (x.level === 'error' ? problems : warnings).push(`shaders/${f} ${said(x)}`);
    return { name, path: `${folder}/${f}`, size: bytes.length, sha256: sha256(bytes) };
  });
  const site = `scripts/${dir}/web`;
  const web = (existsSync(site) ? readdirSync(site).sort() : []).map((name) => {
    const bytes = readFileSync(join(site, name));
    if (!Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)) problems.push(`web/${name}: not UTF-8 text`);
    return { name, path: `${site}/${name}`, size: bytes.length, sha256: sha256(bytes) };
  });
  const data = readDataFiles(dir);
  problems.push(...data.problems);
  warnings.push(...data.warnings);
  const sizes = (list) => list.map((e) => ({ name: e.name, bytes: e.size }));
  problems.push(...packIssues(code, sizes(entries), sizes(web), sizes(data.entries)).map(said));
  return { problems, warnings, entries, web, data: data.entries };
}

/** The modules of the plugin [dir], in its modules folder: what is wrong with the files, their texts by name, and their entries in the list. */
function readModules(dir, lang) {
  const folder = `scripts/${dir}/modules`;
  const problems = [];
  const texts = {};
  const entries = (existsSync(folder) ? readdirSync(folder).sort() : []).flatMap((f) => {
    const at = `modules/${f}`;
    if (!/^[a-z0-9][a-z0-9-]{0,39}\.(lua|js)$/.test(f)) {
      problems.push(`${at}: only .lua or .js files go there, named with small letters, digits and -, at most 40`);
      return [];
    }
    if (!f.endsWith(`.${lang}`)) {
      problems.push(`${at}: a module is in its plugin's language, ${lang === 'js' ? 'JavaScript' : 'Lua'}`);
      return [];
    }
    const bytes = readFileSync(join(folder, f));
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) problems.push(`${at}: not UTF-8 text`);
    if (!bytes.length) problems.push(`${at}: it is empty`);
    const syntax = syntaxError(join(folder, f), lang, text, true);
    if (syntax) problems.push(`${at}: syntax: ${syntax}`);
    texts[f.slice(0, -lang.length - 1)] = text;
    return [{ name: f, path: `${folder}/${f}`, size: bytes.length, sha256: sha256(bytes) }];
  });
  return { problems, texts, entries };
}

/** The pictures of the plugin [dir], in its pictures folder: what is wrong with the files there, and their entries in the list. */
function readPictures(dir) {
  const folder = `scripts/${dir}/pictures`;
  if (!existsSync(folder)) return { problems: [], entries: [] };
  if (!statSync(folder).isDirectory()) return { problems: ['pictures: it has to be a folder. Put the pictures in it'], entries: [] };
  const names = readdirSync(folder).sort();
  const inner = names.filter((f) => statSync(join(folder, f)).isDirectory());
  const files = Object.fromEntries(names.filter((f) => !inner.includes(f)).map((f) => [f, readFileSync(join(folder, f))]));
  const { problems, pictures } = checkPictures(files);
  problems.push(...inner.map((f) => `pictures/${f}: no folder goes there. Take it away`));
  const entries = pictures.map(({ name, width, height }) =>
    ({ name, path: `${folder}/${name}`, size: files[name].length, sha256: sha256(files[name]), width, height }));
  return { problems, entries };
}

function check(dir) {
  const problems = [];
  const files = readdirSync(join('scripts', dir)).filter((f) => /\.(lua|js)$/.test(f));
  if (files.length !== 1) {
    if (!NAME.test(dir)) problems.push('folder name: lowercase letters, digits, - and _ only, up to 40');
    if (RESERVED.includes(dir)) problems.push(`folder name: ${dir} is a Kolahal command, so Kolahal doesn't install a plugin of that name`);
    return { problems: [...problems, `one .lua or .js file per folder, found ${files.length}`] };
  }
  const file = files[0];
  const lang = file.endsWith('.js') ? 'js' : 'lua';
  if (file !== `${dir}.${lang}`) problems.push(`the file must be named ${dir}.${lang}`);
  const path = join('scripts', dir, file);
  const bytes = readFileSync(path);
  const code = bytes.toString('utf8');

  // What Kolahal's editor would say, and what the library asks for besides (rules.mjs).
  const modules = readModules(dir, lang);
  const { kolahal, library, header } = checkScript({ name: dir, code, lang, api: API[lang], modules: modules.texts });
  const all = [...kolahal, ...library].sort(byPlace);
  problems.push(...modules.problems, ...all.filter((x) => x.level === 'error').map(said));
  const warnings = all.filter((x) => x.level === 'warning').map(said);
  const syntax = syntaxError(path, lang, code);
  if (syntax) problems.push(`syntax: ${syntax}`);
  const pack = checkPack(dir, code);
  problems.push(...pack.problems);
  warnings.push(...pack.warnings);
  const pictures = readPictures(dir);
  problems.push(...pictures.problems);

  const every = value(code, 'every');
  return {
    problems,
    warnings,
    entry: {
      name: dir,
      lang,
      path: `scripts/${dir}/${file}`,
      title: header.title,
      desc: header.desc,
      author: header.author,
      version: header.version,
      tags: header.tags,
      uses: header.uses,
      on: header.events,
      // One with a screen of its own is a command, as Kolahal reads it.
      command: header.command,
      every: every ? parseInterval(every) || null : null,
      at: (value(code, 'at') ?? '').split(/[,\s]+/).filter(Boolean).map(normalizeTime).filter(Boolean),
      notify: header.notify,
      requires: header.requires,
      size: bytes.length,
      sha256: sha256(bytes),
      // The files it brings. A Kolahal before 1.15.0 doesn't read them, and doesn't install the plugin (@requires).
      ...(pack.entries.length ? { shaders: pack.entries } : {}),
      ...(pack.web.length ? { web: pack.web } : {}),
      // Its other code files, which a Kolahal before 1.17.0 doesn't know, in the same way.
      ...(modules.entries.length ? { modules: modules.entries } : {}),
      // What its setup downloads, which a Kolahal before 1.28.0 doesn't know, in the same way.
      ...(pack.data.length ? { data: pack.data } : {}),
      // What Get plugins shows of it. A Kolahal before 1.19.0 doesn't read them.
      ...(pictures.entries.length ? { pictures: pictures.entries } : {}),
    },
  };
}

// ---- shaders (AGSL, Kolahal 0.5.17 and newer) ----------------------------------------------------

function checkShaderDir(dir) {
  const files = readdirSync(join('shaders', dir));
  const file = `${dir}.agsl`;
  if (files.length !== 1 || files[0] !== file) return { problems: [`one file per folder, ${file}, found ${files.join(', ') || 'none'}`] };
  const path = `shaders/${dir}/${file}`;
  const bytes = readFileSync(path);
  const code = bytes.toString('utf8');
  const problems = [];
  if (!Buffer.from(code, 'utf8').equals(bytes)) problems.push('not UTF-8 text');
  // Shaders are not compiled here: Android has the compiler (and the website's Shader preview, Skia's own).
  const { kolahal, library, header } = checkShader({ name: dir, code });
  const all = [...kolahal, ...library].sort((a, b) => a.line - b.line);
  problems.push(...all.filter((x) => x.level === 'error').map(said));
  return {
    problems,
    warnings: all.filter((x) => x.level === 'warning').map(said),
    entry: {
      name: dir,
      path,
      title: header.title,
      desc: header.desc,
      author: header.author,
      version: header.version,
      license: header.license,
      tags: header.tags.map((t) => t.toLowerCase()),
      animated: header.animated,
      // It follows how the phone leans: Kolahal says so in Get more shaders.
      tilt: header.tilt,
      // For the filters of Get more shaders: what it works well over, how much of it can be changed, and a one-off's seconds.
      suits: header.suits,
      // The fade toward the newest lines is one setting for all shaders in Kolahal, not a shader's own (ShaderParam.isFade there).
      params: header.params.filter((p) => !(p.title.toLowerCase() === 'fade toward the newest lines' && p.min === 0 && p.max === 1 && !p.whole)).length,
      once: header.once ?? undefined,
      requires: header.requires,
      size: bytes.length,
      sha256: sha256(bytes),
    },
  };
}

// A link would publish a file from outside this repository: what is read and copied below follows one.
const links = ['scripts', 'shaders'].flatMap((root) => {
  if (!lstatSync(root, { throwIfNoEntry: false })) return [];
  if (lstatSync(root).isSymbolicLink()) return [root];
  return readdirSync(root, { recursive: true }).map((f) => join(root, f)).filter((f) => lstatSync(f).isSymbolicLink());
});
for (const f of links) console.log(`::error file=${f}::${f} is a link: only files and folders go there`);
if (links.length) process.exit(1);

const folders = (root) => (existsSync(root) ? readdirSync(root).filter((d) => statSync(join(root, d)).isDirectory()).sort() : []);
const dirs = folders('scripts');
let failed = false;
const entries = [];
for (const dir of dirs) {
  const { problems, warnings, entry } = check(dir);
  for (const w of warnings ?? []) console.log(`::warning file=scripts/${dir}::${dir}: ${w}`);
  if (problems.length) {
    failed = true;
    for (const p of problems) console.log(`::error file=scripts/${dir}::${dir}: ${p}`);
  } else {
    console.log(`ok  ${entry.path}  ${entry.title} ${entry.version}`);
    entries.push(entry);
  }
}
const shaders = [];
for (const dir of folders('shaders')) {
  const { problems, warnings, entry } = checkShaderDir(dir);
  for (const w of warnings ?? []) console.log(`::warning file=shaders/${dir}::${dir}: ${w}`);
  if (problems.length) {
    failed = true;
    for (const p of problems) console.log(`::error file=shaders/${dir}::${dir}: ${p}`);
  } else {
    console.log(`ok  ${entry.path}  ${entry.title} ${entry.version}`);
    shaders.push(entry);
  }
}
if (failed) process.exit(1);

const out = process.argv.indexOf('--out');
if (out > 0) {
  const site = process.argv[out + 1];
  for (const e of entries) {
    mkdirSync(join(site, 'scripts', e.name), { recursive: true });
    copyFileSync(e.path, join(site, e.path));
    for (const s of [...(e.shaders ?? []), ...(e.web ?? []), ...(e.modules ?? []), ...(e.data ?? []), ...(e.pictures ?? [])]) {
      mkdirSync(dirname(join(site, s.path)), { recursive: true });
      copyFileSync(s.path, join(site, s.path));
    }
  }
  for (const s of shaders) {
    mkdirSync(join(site, 'shaders', s.name), { recursive: true });
    copyFileSync(s.path, join(site, s.path));
  }
  // `shaders` is beside `scripts` and format stays 1: a Kolahal from before shaders reads only `scripts`.
  const index = { format: 1, commit: process.env.GITHUB_SHA ?? null, scripts: entries, ...(shaders.length ? { shaders } : {}) };
  writeFileSync(join(site, 'index.json'), JSON.stringify(index, null, 2) + '\n');
  console.log(`wrote ${join(site, 'index.json')}: ${entries.length} plugins, ${shaders.length} shaders`);
}
