// Repo guard: stops the build when known malware patterns are in the code.
// Reads files only. Uses no packages, so it can run before anything is installed.
//   node scripts/repo-guard.mjs [folder]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
// Build output is skipped locally. In CI only .git, node_modules and .next are, so nothing committed can hide there.
const SKIP_DIRS = new Set(['.git', 'node_modules', '.next', ...(process.env.CI ? [] : ['dist', 'build', 'out', 'coverage', '.vercel', '.turbo'])]);
const CODE = new Set(['', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.json', '.sh', '.cmd', '.bat', '.ps1']);
const FONTS = new Set(['.woff', '.woff2', '.ttf', '.otf', '.eot']);
const DROPPED = new Set(['temp_auto' + '_push.bat', 'temp_interactive' + '_push.bat', 'branch_' + 'structure.json']);

// Written in pieces so this file does not match its own rules.
const SIGNATURES = [
  new RegExp('global' + '\\.i\\s*=\\s*[\'"]A\\d'),
  new RegExp('global' + '\\[\\s*[\'"](_V|!|_t_s|_t_u)[\'"]\\s*\\]\\s*='),
  new RegExp('x-payload' + '-b64', 'i'),
  new RegExp('eslint' + '-check\\.(cmd|sh)'),
  new RegExp('npm-ws' + '-runner'),
];

const problems = [];
const report = (file, why) => problems.push(`${relative(root, file).replaceAll('\\', '/')}: ${why}`);

function checkPackageJson(file, text) {
  let scripts;
  try {
    scripts = JSON.parse(text).scripts ?? {};
  } catch {
    return report(file, 'is not valid JSON');
  }
  for (const [name, command] of Object.entries(scripts)) {
    if (/(^|[\s;&|])node\s+(\.\/)?init(\.js)?(?=$|[\s;&|])/.test(command)) report(file, `script "${name}" runs the hidden "init" file`);
    if (/node\s+(-e|--eval|-p)\b/.test(command)) report(file, `script "${name}" runs inline code`);
    if (/node\s+\S+\.(woff2?|ttf|otf|eot|png|jpe?g|svg|ico)\b/i.test(command)) report(file, `script "${name}" runs a font or image as code`);
    if (/(curl|wget)\b[^|]*\|\s*(ba|z)?sh\b/.test(command)) report(file, `script "${name}" downloads and runs code`);
  }
}

function checkFile(file) {
  const name = basename(file);
  const ext = extname(name).toLowerCase();
  if (DROPPED.has(name)) report(file, 'file left by the malware');

  if (FONTS.has(ext)) {
    const head = readFileSync(file).subarray(0, 4096).toString('latin1');
    if (!head.includes('\0')) report(file, 'font file contains text, not a font');
    return;
  }
  const isIgnoreFile = name === '.gitignore';
  if (!CODE.has(ext) && !isIgnoreFile) return;
  if (statSync(file).size > 5_000_000) return;

  const text = readFileSync(file, 'utf8');
  if (isIgnoreFile) {
    for (const line of text.split(/\r?\n/)) if (DROPPED.has(line.trim())) report(file, `hides malware file ${line.trim()}`);
    return;
  }
  if (SIGNATURES.some((rule) => rule.test(text))) report(file, 'contains known malware code');
  if (/\S[ \t]{150,}\S/.test(text) || /^[ \t]{300,}\S/m.test(text)) report(file, 'has code pushed far off the right side of the screen');
  if (file.replaceAll('\\', '/').includes('/.vscode/') && /"?runOn"?\s*:\s*"folderOpen"/.test(text)) report(file, 'runs a command when the folder is opened');
  if (name === 'package.json') checkPackageJson(file, text);
}

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path);
    } else if (entry.isFile()) checkFile(path);
  }
}

walk(root);
if (problems.length) {
  console.error(`\nREPO GUARD: stopped. ${problems.length} problem(s) found:\n`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error('\nDo not run or open this code. Tell the team.\n');
  process.exit(1);
}
console.log('Repo guard: clean.');
