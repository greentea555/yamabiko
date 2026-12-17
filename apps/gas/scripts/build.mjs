import { build } from 'esbuild'
import { copyFile, mkdir } from 'node:fs/promises'

await mkdir('dist', { recursive: true })
await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/Code.js',
  bundle: true,
  format: 'iife',
  globalName: 'YamabikoWorker',
  platform: 'neutral',
  target: 'es2020',
  footer: {
    js: [
      'runWorker',
      'checkEnvironment',
      'initializeStorage',
      'initializeReplyStorage',
    ]
      .map(
        (name) =>
          `function ${name}() { return YamabikoWorker.${name}().then(function(result) { console.log(JSON.stringify(result)); return result; }); }`,
      )
      .join('\n'),
  },
})
await copyFile('appsscript.json', 'dist/appsscript.json')
