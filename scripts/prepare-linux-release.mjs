import { buildProductHelp } from './build-product-help.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';

if(process.platform!=='linux'||process.arch!=='x64')throw new Error('Release runtime must be prepared on Linux x64');
const [directory,commit]=process.argv.slice(2),root=path.resolve(directory||'');
if(!/^[a-f0-9]{40}$/.test(commit||''))throw new Error('A frozen commit is required');
for(const name of ['.env','data','.git','AGENTS.md','AGENTS.local.md','DEPLOY.md','CONTINUOUS-REQUIREMENTS.md'])if(fs.existsSync(path.join(root,name)))throw new Error('Local/runtime data must not enter release: '+name);
for(const name of ['package.json','package-lock.json','server/index.ts','server/file-parser-worker.mjs','server/archive-validation.mjs', 'server/workbuddy-restricted.mjs','dist/index.html','protected-tools/manifest.json','project-evolution/generated.json','node_modules/tsx/dist/cli.mjs'])fs.accessSync(path.join(root,name));
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'))),lock=JSON.parse(fs.readFileSync(path.join(root,'package-lock.json')));
const help=JSON.parse(fs.readFileSync(path.join(root,'server/.product-help.json')));
if(help.formatVersion!==1||help.version!==pkg.version)throw new Error('Product help must match release version');
if (JSON.stringify(help) !== JSON.stringify(buildProductHelp())) throw new Error('Product help differs from build sources');
if(pkg.version!==lock.version||pkg.version!==lock.packages[''].version)throw new Error('Release versions do not agree');
const require=createRequire(path.join(root,'package.json'));
const sharp=require('sharp');await sharp({create:{width:1,height:1,channels:3,background:'red'}}).png().toBuffer();
require('mammoth');require('exceljs');
await import(require.resolve('pdfjs-dist/legacy/build/pdf.mjs'));
const files = {};
const modules = new Map();
const sha = data => createHash('sha256').update(data).digest('hex');
function visit(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    const name = path.relative(root, file);
    if (entry.isDirectory()) visit(file);
    else if (entry.isSymbolicLink() && name.startsWith('node_modules/')) {
      modules.set(name, 'link:' + sha(fs.readlinkSync(file)));
    } else if (entry.isFile()) {
      const hash = sha(fs.readFileSync(file));
      if (name.startsWith('node_modules/')) modules.set(name, (fs.statSync(file).mode & 0o111) + ':' + hash);
      else files[name] = hash;
    } else throw new Error('Unexpected release member: ' + name);
  }
}
visit(root);
const tree = createHash('sha256');
for (const name of [...modules.keys()].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
  tree.update(name + '\0' + modules.get(name) + '\n');
}
const manifest = JSON.stringify({
  commit, version: pkg.version, node: process.version, platform: process.platform, arch: process.arch,
  dependencies: 'production-linux-node_modules', modulesSha256: tree.digest('hex'), files,
}, null, 2);
if (Buffer.byteLength(manifest) >= 2 * 1024 ** 2) throw new Error('Release manifest too large');
fs.writeFileSync(path.join(root, '.release-manifest.json'), manifest, { flag: 'wx' });
console.log(JSON.stringify({ commit, version: pkg.version, sourceFiles: Object.keys(files).length, modules: modules.size }));
