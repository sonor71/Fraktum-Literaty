import fs from 'node:fs';
import path from 'node:path';
import {bundleStudio} from './scripts/studio-bundle.mjs';
import {fileURLToPath} from 'node:url';
import {createRuntimeConfig,loadEnvironment,serializeRuntimeConfig} from './scripts/runtime-config.mjs';

const root=path.dirname(fileURLToPath(import.meta.url));
const dist=path.join(root,'dist');
// Validate before touching dist so a missing Vercel variable cannot replace a
// healthy deployment artifact with an unusable build.
const runtimeConfig=createRuntimeConfig(loadEnvironment(root));

fs.rmSync(dist,{recursive:true,force:true});
fs.mkdirSync(dist,{recursive:true});

// App shell and source modules keep their paths.
const commit = process.env.COMMIT_SHA || process.env.VERCEL_GIT_COMMIT_SHA || '';
const build = process.env.BUILD_ID || process.env.VERCEL_DEPLOYMENT_ID || '';
if ((commit && !/^[a-f0-9]{40,64}$/.test(commit)) || (build && !/^[a-zA-Z0-9._-]{1,120}$/.test(build))) {
  throw new Error('Invalid build identity');
}
const buildInfo = {candidate:'0.27.0', acceptance:'candidate', commit:commit||null, id:build||null};
fs.writeFileSync(path.join(dist,'build-info.json'), JSON.stringify(buildInfo)+'\n');
const index = fs.readFileSync(path.join(root,'index.html'), 'utf8');
const identity = commit && build ? `v${buildInfo.candidate} · ${commit.slice(0,12)} · ${build}` : 'development';
fs.writeFileSync(path.join(dist,'index.html'), index.replace('name="fraktum-build" content="development"', `name="fraktum-build" content="${identity}"`));
fs.cpSync(path.join(root,'src'),path.join(dist,'src'),{recursive:true});
for(const [modulePath,bundle] of bundleStudio(root))fs.writeFileSync(path.join(dist,modulePath),bundle);
fs.writeFileSync(path.join(dist,'runtime-config.js'),serializeRuntimeConfig(runtimeConfig));

// Files inside /public are served from the site root both locally and on Vercel.
const publicDir=path.join(root,'public');
if(fs.existsSync(publicDir)){
  for(const entry of fs.readdirSync(publicDir)){
    fs.cpSync(path.join(publicDir,entry),path.join(dist,entry),{recursive:true});
  }
}

console.log('Built static app to ./dist');
