import {buildSync} from 'esbuild';
import path from 'node:path';

const communication=['/src/communities/Wiki.js','/src/communication/GroupCall.js'];
const modules=['/src/editor/RichText.js','/src/editor/DraftCompression.js','/src/publishing/ManuscriptImport.js','/src/publishing/PortableBackup.js','/src/publishing/ManuscriptExport.js','/src/publishing/ExportMarkup.js','/src/publishing/PrintLayout.js','/src/publishing/VersionComparison.js'];

export function bundleStudio(root,{deferCommunication=false}={}){
  const bundles=new Map();
  for(const modulePath of [...modules,...communication]){
    const build=()=>buildSync({
      entryPoints:[path.join(root,modulePath)],
      bundle:true,format:'esm',target:'es2022',minify:true,legalComments:'inline',write:false
    }).outputFiles[0].contents;
    bundles.set(modulePath,deferCommunication&&communication.includes(modulePath)?build:build());
  }
  return bundles;
}
