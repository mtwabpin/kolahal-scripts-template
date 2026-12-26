#!/usr/bin/env node
// Makes the pictures of a plugin that Get plugins shows: its pages, its widgets and what its command prints. Kolahal draws
// them, on a phone or an emulator attached to this computer, and they go in the plugin's `pictures` folder.
//
//   node tools/pictures.mjs spent               the plugin scripts/spent
//   node tools/pictures.mjs spent week          one after another
//   node tools/pictures.mjs ../mine/spent       a plugin's folder anywhere
//   --as-is            picture the plugin on the phone as it is, with its own entries
//   --serial <id>      the phone to use, when several are attached (`adb devices` lists them)
//   --app <package>    the Kolahal to use, when the phone has several
//   --yes              don't ask on the phone: only a debug build of Kolahal heeds it
//
// Without --as-is, Kolahal installs the plugin for the pictures, fills it as its pictures/sample.json says, and takes it away.
// Exit status: 0 when every plugin has its pictures; 1 when one has none; 2 when the command line is wrong; 3 when adb, the
// phone or Kolahal on it is missing.
//
// Needs Node 20 or newer, adb, and Kolahal 1.19.0 or newer on the phone. No packages.
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { NAME, older } from './rules.mjs';
import { PICTURE_BYTES, PICTURE_NAMES, SAMPLE, checkPictures, sampleIssues } from './picture-rules.mjs';
import { readZip, writeZip } from './zip.mjs';

const USAGE = 'usage: node tools/pictures.mjs <plugin> [more plugins] [--as-is] [--serial <id>] [--app <package>] [--yes]';
const APPS = ['com.mtwabpin.kolahal', 'com.mtwabpin.kolahal.debug'];
const FROM = '1.19.0';
const SCREEN = 'com.mtwabpin.kolahal.ui.pictures.PluginPicturesActivity';
const TOO_OLD = `Kolahal on the phone can't make pictures. Install Kolahal ${FROM} or newer`;

/** How long to wait, in milliseconds: between two looks at the status, for a run to start, for an end that reads as the last run's did, for the tap on the phone, for the drawing, and for one adb command. */
const LIMITS = { poll: 700, start: 30_000, same: 5_000, asking: 5 * 60_000, working: 10 * 60_000, adb: 60_000 };

/** What went wrong, in words for the author. [status]: the exit status it ends the tool with; 1 goes on with the next plugin. */
class Problem extends Error {
  constructor(message, status = 1) {
    super(message);
    this.status = status;
  }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Text from the phone, in one line and without control characters, which a terminal would act on. */
const plain = (text) => String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();

// ---- the computer ----------------------------------------------------------------------------------

/** Where adb is: the PATH, then the Android SDK that a variable names, then the folders it usually is in. */
function findAdb(env) {
  const file = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const home = env.HOME || env.USERPROFILE || homedir();
  const sdks = [
    env.ANDROID_HOME, env.ANDROID_SDK_ROOT, env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Android', 'Sdk'),
    join(home, 'Android', 'Sdk'), join(home, 'Library', 'Android', 'sdk'),
  ].filter(Boolean);
  const path = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  const found = [...path, ...sdks.map((sdk) => join(sdk, 'platform-tools'))].map((dir) => join(dir, file))
    .find((f) => statSync(f, { throwIfNoEntry: false })?.isFile());
  if (!found) {
    throw new Problem('adb isn\'t on this computer, or not where this tool looks. Install Android\'s SDK Platform Tools ' +
      '(https://developer.android.com/tools/releases/platform-tools), and add their folder to the PATH or set ANDROID_HOME', 3);
  }
  return found;
}

/** Runs [file] with [args], never through a shell, and [input] as what it reads. Gives its exit status and output. */
function run(file, args, { env, limit, input }) {
  return new Promise((done, fail) => {
    const child = spawn(file, args, { env, windowsHide: true, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    let late = false;
    const timer = setTimeout(() => { late = true; child.kill(); }, limit);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => { clearTimeout(timer); fail(new Problem(`adb doesn't start: ${e.message}`, 3)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (late) fail(new Problem('The phone doesn\'t answer. Check the cable, unlock the phone, and try again'));
      else done({ code, out: Buffer.concat(out), err: Buffer.concat(err).toString('utf8') });
    });
    // A command that ends before it has read everything says why in its output.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

/** The folder and name of the plugin that [arg] means: a name is one of this repository, anything else is a path. */
function pluginOf(arg) {
  const folder = NAME.test(arg) ? join(fileURLToPath(new URL('../scripts', import.meta.url)), arg) : resolve(arg);
  const name = basename(folder);
  if (!NAME.test(name)) throw new Problem(`${JSON.stringify(name)} can't be a plugin's name: lowercase letters, digits, - and _ only, up to 40`);
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Problem(`there is no folder ${folder}. Give the name of a plugin in scripts, or the path of a plugin's folder`);
  }
  return { folder, name };
}

/** The files of the plugin's [folder] that Kolahal's Import takes, and its sample.json. */
function filesOf({ folder, name }) {
  const mains = readdirSync(folder).filter((f) => /\.(lua|js)$/.test(f));
  if (mains.length !== 1 || ![`${name}.lua`, `${name}.js`].includes(mains[0])) {
    throw new Problem(`${folder} needs one plugin file, ${name}.lua or ${name}.js, and has ${mains.join(', ') || 'none'}`);
  }
  const inside = ['shaders', 'web', 'modules'].flatMap((sub) => (existsSync(join(folder, sub))
    ? readdirSync(join(folder, sub)).filter((f) => !f.startsWith('.')).sort().map((f) => `${sub}/${f}`) : []));
  const sample = `pictures/${SAMPLE}`;
  return [mains[0], ...inside, ...(existsSync(join(folder, sample)) ? [sample] : [])].map((f) => {
    const path = join(folder, f);
    if (!lstatSync(path).isFile()) throw new Problem(`${path} isn't a file. Only files go there, no folders or links`);
    const bytes = readFileSync(path);
    if (f === sample) {
      const issues = sampleIssues(bytes);
      if (issues.length) throw new Problem(issues.map((p) => `${sample}: ${p}`).join('\n'));
    }
    return { name: f, bytes };
  });
}

/** Puts [files], pictures by name, in the plugin's `pictures` folder in place of those there. sample.json stays. */
function writePictures(folder, files) {
  const to = join(folder, 'pictures');
  const there = lstatSync(to, { throwIfNoEntry: false });
  if (there && !there.isDirectory()) throw new Problem(`${to} isn't a folder. Take it away, and try again`);
  mkdirSync(to, { recursive: true });
  // Written beside the old ones first: a full disk leaves those as they are.
  const beside = (name) => join(to, `.${name}.part`);
  try {
    for (const [name, bytes] of Object.entries(files)) writeFileSync(beside(name), bytes);
    for (const name of PICTURE_NAMES) {
      if (files[name]) renameSync(beside(name), join(to, name));
      else rmSync(join(to, name), { force: true });
    }
  } finally {
    for (const name of Object.keys(files)) rmSync(beside(name), { force: true });
  }
  return to;
}

// ---- the phone -------------------------------------------------------------------------------------

/** The serial number of the phone to use: [wanted], else the only one attached. */
async function findDevice(adb, wanted) {
  const { code, out, err } = await adb(['devices', '-l']);
  if (code !== 0) throw new Problem(`adb doesn't work: ${plain(err) || `exit status ${code}`}`, 3);
  const devices = out.toString('utf8').split(/\r?\n/).flatMap((line) => {
    const m = /^(\S.*?)\s+(device|unauthorized|authorizing|offline|connecting|no permissions|recovery|sideload|bootloader|rescue|host)\b(.*)$/.exec(line);
    return m ? [{ serial: m[1], state: m[2], model: /\bmodel:(\S+)/.exec(m[3])?.[1] }] : [];
  });
  const list = devices.map((d) => `  ${d.serial}  ${d.model ?? ''}${d.state === 'device' ? '' : ` (${d.state})`}`).join('\n');
  if (wanted && !devices.some((d) => d.serial === wanted)) {
    throw new Problem(`no phone ${wanted} is attached.${list ? ` These are:\n${list}` : ' None is'}`, 3);
  }
  const ready = devices.filter((d) => (wanted ? d.serial === wanted : d.state === 'device'));
  if (ready.length > 1) throw new Problem(`several phones are attached. Name one with --serial:\n${list}`, 3);
  const one = ready[0] ?? devices[0];
  if (!one) {
    throw new Problem('no phone is attached. Turn on USB debugging in the phone\'s Developer options and connect it with a cable, or start an emulator', 3);
  }
  if (one.state === 'unauthorized' || one.state === 'authorizing') {
    throw new Problem(`${one.serial} doesn't allow this computer yet. Unlock the phone, tap Allow where it asks about USB debugging, and try again`, 3);
  }
  if (one.state !== 'device') throw new Problem(`${one.serial} isn't ready (${one.state}). Connect it again, and try again`, 3);
  return one;
}

/** The Kolahal to use on the phone: [wanted], else the released one, else the debug build. */
async function findApp(adb, wanted) {
  const { code, out, err } = await adb(['shell', 'pm', 'list', 'packages', wanted ?? APPS[0]]);
  const text = out.toString('utf8');
  if (code !== 0) throw new Problem(`the phone doesn't list its apps: ${plain(err) || plain(text)}`, 3);
  const there = text.split(/\r?\n/).map((l) => l.replace(/^package:/, '').trim());
  const app = (wanted ? [wanted] : APPS).find((a) => there.includes(a));
  if (!app) {
    throw new Problem(wanted ? `${wanted} isn't on the phone. Leave out --app, or install it`
      : `Kolahal isn't on the phone. Install Kolahal ${FROM} or newer: https://github.com/mtwabpin/kolahal`, 3);
  }
  const about = (await adb(['shell', 'dumpsys', 'package', app])).out.toString('utf8');
  const version = /\bversionName=(\d+\.\d+\.\d+)/.exec(about)?.[1];
  if (version && older(version, FROM)) {
    throw new Problem(`${app} on the phone is Kolahal ${version}, and pictures need ${FROM} or newer. Update it${wanted ? '' : ', or name another with --app'}`, 3);
  }
  return { app, version };
}

/** Throws when what an adb command printed is an error of the phone's: `content` and `am` don't always end with a status. */
function refuse({ code, out, err }, doing) {
  const text = `${out.subarray(0, 4000).toString('utf8')}\n${err}`;
  if (/could not find provider|unknown authority|does not exist/i.test(text)) throw new Problem(TOO_OLD, 3);
  if (/permission denial|securityexception/i.test(text)) throw new Problem(`the phone doesn't let adb ${doing}: ${plain(text).slice(0, 300)}`);
  if (code !== 0 || /^\s*(\[ERROR\]|Error\b|Exception\b|[\w.]+Exception\b)/m.test(text)) {
    throw new Problem(`the phone couldn't ${doing}: ${plain(text).slice(0, 300) || `exit status ${code}`}`);
  }
}

/** Makes the pictures of the plugin at [folder] called [name], and gives the folder they are in with each one's size. */
async function picture({ folder, name }, { adb, app, asIs, yes, limits, say }) {
  const uri = (path) => `content://${app}.pictures/${path}`;
  const readStatus = async () => {
    const got = await adb(['exec-out', 'content', 'read', '--uri', uri(`status/${name}`)]);
    const text = got.out.toString('utf8').trim();
    try {
      const status = JSON.parse(text);
      if (typeof status?.state === 'string') return { ...status, text };
    } catch { /* What it printed is an error, or cut short. */ }
    refuse(got, 'read the status');
    throw new Problem(`the phone's answer can't be read: ${plain(text).slice(0, 300) || 'it is empty'}`);
  };

  const zip = asIs ? null : writeZip(filesOf({ folder, name }));
  // A run from before can have left its end here, which isn't this one's.
  const before = (await readStatus()).text;
  // Not exec-in, which doesn't wait for the phone to have the file: a Kolahal that is open looked for it too early.
  if (zip) refuse(await adb(['shell', '-T', 'content', 'write', '--uri', uri(`in/${name}.zip`)], zip), 'take the plugin');
  refuse(await adb(['shell', 'am', 'start', '-W', '-n', `${app}/${SCREEN}`, '--es', 'plugin', name,
    ...(asIs ? [] : ['--ez', 'sample', 'true']), ...(yes ? ['--ez', 'yes', 'true'] : [])]), 'open the screen for pictures');

  const started = Date.now();
  let state = 'none';
  let since = started;
  let told = '';
  let unread = 0;
  let status;
  for (;;) {
    try {
      status = await readStatus();
      unread = 0;
    } catch (e) {
      // Once can be a loose cable.
      if (++unread >= 3) throw e;
      status = null;
    }
    // The same end as before is the last run's, or this one failed at once for the same reason: that is told after a moment.
    const old = state === 'none' && status?.text === before &&
      (status.state === 'done' || (['failed', 'cancelled'].includes(status.state) && Date.now() - started < limits.same));
    const now = !status || old ? state : status.state;
    if (now !== state) {
      state = now;
      since = Date.now();
      if (state === 'asking') say(`${name}: look at the phone. It shows what ${name} uses, and asks. Tap Make pictures there`);
    }
    // At the end, it says what has no picture, and why.
    if (['working', 'done'].includes(state) && plain(status?.said) && plain(status.said) !== told) say(`${name}: ${told = plain(status.said)}`);
    if (state === 'done') break;
    if (state === 'failed') throw new Problem(plain(status.said) || 'the phone couldn\'t make the pictures, and doesn\'t say why');
    if (state === 'cancelled') throw new Problem(plain(status.said) || 'cancelled on the phone');
    if (!['none', 'asking', 'working'].includes(state)) throw new Problem(`the phone answers with a state this tool doesn't know: ${plain(state).slice(0, 60)}. Update this repository`);
    if (Date.now() - since > limits[state === 'none' ? 'start' : state]) {
      throw new Problem({
        none: 'the phone didn\'t start. Unlock it, and try again',
        asking: 'nobody answered on the phone. Try again, and tap Make pictures there',
        working: 'the phone isn\'t done after a long time. Look at what it shows, and try again',
      }[state]);
    }
    await sleep(limits.poll);
  }

  const got = await adb(['exec-out', 'content', 'read', '--uri', uri(`out/${name}.zip`)]);
  if (got.out.toString('latin1', 0, 2) !== 'PK') {
    refuse(got, 'send the pictures');
    throw new Problem('the phone sent no pictures. Try again');
  }
  let files;
  try { files = readZip(got.out, { names: PICTURE_NAMES, most: PICTURE_BYTES }); } catch (e) {
    throw new Problem(`what the phone sent can't be used: ${plain(e.message)}`);
  }
  const { problems, pictures } = checkPictures(files);
  if (problems.length) throw new Problem(`what the phone sent can't be used:\n${problems.join('\n')}`);
  if (!pictures.length) throw new Problem('there was nothing to picture');
  return { to: writePictures(folder, files), pictures: pictures.map((p) => ({ ...p, bytes: files[p.name].length })) };
}

// ---- the command -----------------------------------------------------------------------------------

/** Runs the tool with the words [argv] after its name, and gives its exit status. */
export async function main(argv, { env = process.env, limits = LIMITS, say = console.log, complain = console.error } = {}) {
  let options;
  let names;
  try {
    ({ values: options, positionals: names } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        'as-is': { type: 'boolean' }, serial: { type: 'string' }, app: { type: 'string' }, yes: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (e) {
    complain(`${e.message}\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    say(USAGE);
    return 0;
  }
  if (!names.length) {
    complain(USAGE);
    return 2;
  }
  if (options.app !== undefined && !/^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/.test(options.app)) {
    complain(`--app takes a package such as ${APPS[1]}\n${USAGE}`);
    return 2;
  }

  let failed = 0;
  try {
    const file = findAdb(env);
    const plainAdb = (args, input) => run(file, args, { env, limit: limits.adb, input });
    const device = await findDevice(plainAdb, options.serial ?? (env.ANDROID_SERIAL || undefined));
    const adb = (args, input) => plainAdb(['-s', device.serial, ...args], input);
    const { app, version } = await findApp(adb, options.app);
    say(`${device.model ?? device.serial}, ${app}${version ? ` ${version}` : ''}`);
    for (const arg of names) {
      try {
        const { to, pictures } = await picture(pluginOf(arg), { adb, app, asIs: options['as-is'], yes: options.yes, limits, say });
        say(`${to}:`);
        for (const p of pictures) say(`  ${p.name}  ${p.width} x ${p.height}, ${Math.ceil(p.bytes / 1024)} KB`);
      } catch (e) {
        if (e.status === 3) throw e;
        failed++;
        complain(`${plain(arg)}: ${e.message}`);
      }
    }
  } catch (e) {
    if (!(e instanceof Problem)) throw e;
    complain(e.message);
    return e.status;
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
