import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
test('portable packaging is deterministic and contains only exact allowlisted files',()=>{
 const dir=mkdtempSync(join(tmpdir(),'margin-package-')); const script=resolve('scripts/package-release.py');
 try{mkdirSync(join(dir,'.openai'));mkdirSync(join(dir,'dist/server'),{recursive:true});
 writeFileSync(join(dir,'.openai/hosting.json'),'{}');writeFileSync(join(dir,'dist/server/index.js'),'export default {}');writeFileSync(join(dir,'secret'),'must not archive');
 const run=()=>execFileSync('python3',[script],{cwd:dir}); run();const first=readFileSync(join(dir,'dist/release.tar.gz'));run();assert.deepEqual(readFileSync(join(dir,'dist/release.tar.gz')),first);
 execFileSync('python3',['-c',`import tarfile\na=tarfile.open('dist/release.tar.gz')\nassert a.getnames()==['.openai/hosting.json','dist/server/index.js']\nassert a.extractfile('.openai/hosting.json').read()==b'{}'\nassert a.extractfile('dist/server/index.js').read()==b'export default {}'\nassert all(m.mtime==0 and m.uid==0 and m.gid==0 and m.mode==0o644 for m in a.getmembers())`],{cwd:dir});
 rmSync(join(dir,'dist/server/index.js'));symlinkSync(join(dir,'secret'),join(dir,'dist/server/index.js'));assert.notEqual(spawnSync('python3',[script],{cwd:dir}).status,0);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
