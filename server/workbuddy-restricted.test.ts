import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

test('Linux service preload restricts only the packaged CLI and cleans up after exit', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-wb-')));
  try {
    const preload = path.join(root, 'server/workbuddy-restricted.mjs');
    const cli = path.join(root, 'node_modules/@tencent-ai/agent-sdk/cli/dist/codebuddy-headless.js');
    fs.mkdirSync(path.dirname(preload), { recursive: true });
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.copyFileSync(new URL('./workbuddy-restricted.mjs', import.meta.url), preload);
    fs.writeFileSync(cli, `
      const { strict: assert } = require('node:assert');
      const net = require('node:net');
      assert.equal(process.env.CODEBUDDY_API_KEY,'fixture');
      assert.equal(process.env.NODE_USE_ENV_PROXY,'0');
      assert.equal(process.env.ORBIT_SENTINEL,undefined);
      assert.equal(process.env.NODE_OPTIONS,undefined);
      assert.equal(process.env.HOME,process.cwd());
      assert.throws(()=>require('node:fs').readFileSync(process.argv[2]),{code:'ERR_ACCESS_DENIED'});
      assert.throws(()=>net.connect(12345,'127.0.0.1'),/restricted transport/);
      const server = net.createServer(socket=>socket.end('private'));
      server.listen(0,'127.0.0.1',()=>{
        const client=net.connect(server.address().port,'127.0.0.1');
        client.on('data',b=>process.stdout.write(b));
        client.on('end',()=>server.close());
      });
    `);
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, '--input-type=module', '-e', `
      import {spawn} from 'node:child_process';
      import assert from 'node:assert/strict';
      import {once} from 'node:events';
      const options={env:{CODEBUDDY_API_KEY:'fixture',NODE_USE_ENV_PROXY:'0',ORBIT_SENTINEL:'private',NODE_OPTIONS:'bad'},stdio:['pipe','pipe','pipe']};
      const args=process.argv.slice(1);
      assert.throws(()=>spawn('node',['wrong'],options));
      assert.throws(()=>spawn('node',args,{...options,shell:true}));
      const child=spawn('node',args,options);
      child.stdout.pipe(process.stdout);
      child.stderr.pipe(process.stderr);
      assert.equal((await once(child,'close'))[0],0);
    `, cli, preload], { encoding: 'utf8', env: { TMPDIR: root }, timeout: 15000 });
    if (process.platform === 'linux') {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'private');
      assert.deepEqual(fs.readdirSync(root).sort(), ['node_modules', 'server']);
    } else {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Linux WorkBuddy preload required/);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
