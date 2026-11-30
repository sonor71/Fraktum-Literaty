import {buildSync} from 'esbuild';
import path from 'node:path';

const modules=['/src/communities/Wiki.js','/src/communication/GroupCall.js','/src/editor/RichText.js','/src/editor/DraftCompression.js','/src/publishing/ManuscriptImport.js','/src/publishing/PortableBackup.js','/src/publishing/ManuscriptExport.js','/src/publishing/ExportMarkup.js','/src/publishing/PrintLayout.js','/src/publishing/VersionComparison.js'];

export function bundleStudio(root){
  const bundles=new Map();
  for(const modulePath of modules){
    const result=buildSync({
      entryPoints:[path.join(root,modulePath)],
      bundle:true,format:'esm',target:'es2022',minify:true,legalComments:'inline',write:false
    });
    bundles.set(modulePath,result.outputFiles[0].contents);
  }
  return bundles;
}
