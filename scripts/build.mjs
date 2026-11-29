import {mkdir,copyFile,readdir,rm,realpath} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));const output=resolve(root,'dist');if(output!==join(root,'dist'))throw new Error('Unexpected build destination.');const existing=await realpath(output).catch(()=>output);if(existing!==output)throw new Error('Build destination must not be a linked directory.');await rm(output,{recursive:true,force:true});await mkdir(join(root,'dist','src'),{recursive:true});await copyFile(join(root,'index.html'),join(root,'dist','index.html'));for(const name of await readdir(join(root,'src')))if(/^[a-z-]+\.(js|css)$/.test(name))await copyFile(join(root,'src',name),join(root,'dist','src',name));console.log('Built public app assets only. No records or runtime files are bundled.');

