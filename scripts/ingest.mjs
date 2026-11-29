import {readFile,writeFile,mkdir,rename,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve,join,relative,isAbsolute,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseMarkdown,mergeSnapshots} from '../src/model.js';
export const REPO=resolve(fileURLToPath(new URL('..',import.meta.url)));
export function privatePath(path){const full=resolve(path),rel=relative(REPO,full);if(!rel||!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep))throw new Error('Keep medical records and prepared snapshots outside the repository.');return full;}
export async function ingest(inputs,out){
 out=privatePath(out);const sources=[];for(const input of inputs){const path=privatePath(input),text=await readFile(path,'utf8');if(text.length>4_000_000)throw new Error('Source exceeds 4 MB.');sources.push({path,text});}
 const signature=createHash('sha256').update('health-view-parser-v1\n'+sources.map(s=>s.path+'\n'+s.text).join('\n')).digest('hex'),dest=join(out,'health-timeline.json');
 try{const prior=JSON.parse(await readFile(dest,'utf8'));if(prior.sourceSignature===signature)return {changed:false,events:prior.events.length};}catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
 const doc=mergeSnapshots(sources.map(({path,text})=>parseMarkdown(text,{name:path.split(/[\\/]/).at(-1)})));doc.sourceSignature=signature;
 await mkdir(out,{recursive:true,mode:0o700});const temp=dest+'.'+process.pid+'.tmp';await writeFile(temp,JSON.stringify(doc,null,2)+'\n',{mode:0o600});await rename(temp,dest);return {changed:true,events:doc.events.length,measurements:doc.labs.length};
}
async function main(){const args=process.argv.slice(2),input=args[args.indexOf('--input')+1],out=args[args.indexOf('--out')+1];if(!args.includes('--input')||!args.includes('--out'))throw new Error('Use --input PRIVATE_HISTORY.md --out PRIVATE_HEALTH_DATA [--watch].');const processOnce=async()=>{const result=await ingest([input],out);console.log(result.changed?'Snapshot updated: '+result.events+' events.':'Unchanged source; reusing prepared snapshot.');};await processOnce();if(args.includes('--watch')){let busy=false;setInterval(async()=>{if(busy)return;busy=true;try{await processOnce();}catch{console.error('Snapshot update failed; previous complete snapshot retained.');}finally{busy=false;}},60000);}}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)main().catch(error=>{console.error(error.message);process.exitCode=1;});

