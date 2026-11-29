import {parseMarkdown,validateSnapshot,mergeSnapshots} from './model.js';
const API='https://www.googleapis.com/drive/v3';
export function folderId(input){const value=input.trim();if(/^[A-Za-z0-9_-]+$/.test(value))return value;try{const u=new URL(value),id=u.pathname.match(/\/folders\/([A-Za-z0-9_-]+)/)?.[1];if(u.hostname==='drive.google.com'&&id)return id;}catch{}throw new Error('Choose a Google Drive folder link or ID.');}
export class HealthDrive{
 constructor(token,{fetcher=globalThis.fetch.bind(globalThis)}={}){this.token=token;this.fetcher=fetcher;this.bodies=new Map();}
 async get(path,params={}){const u=new URL(API+path);u.search=new URLSearchParams(params);const r=await this.fetcher(u,{headers:{Authorization:'Bearer '+this.token},credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer'});if(!r.ok)throw new Error(r.status===401?'Google access expired. Connect again.':r.status===403?'Drive access denied. Check consent and folder sharing.':'Drive could not read this folder or file.');return params.alt==='media'?r.text():r.json();}
 async load(input,onProgress=()=>{}){
  const root=folderId(input);onProgress('Checking your health-data folder…');const folder=await this.get('/files/'+root,{fields:'id,mimeType,trashed',supportsAllDrives:'true'});if(folder.trashed||folder.mimeType!=='application/vnd.google-apps.folder')throw new Error('Choose a folder, not a file.');
  let files=[],pageToken;do{const data=await this.get('/files',{q:`'${root}' in parents and trashed = false`,fields:'nextPageToken,incompleteSearch,files(id,name,modifiedTime,version,size)',pageSize:'1000',supportsAllDrives:'true',includeItemsFromAllDrives:'true',...(pageToken?{pageToken}:{})});if(data.incompleteSearch)throw new Error('Drive returned an incomplete listing.');files.push(...data.files);pageToken=data.nextPageToken;}while(pageToken);
  const snapshots=files.filter(f=>/^health-timeline(?:-[a-f0-9]+)?\.json$/.test(f.name)).sort((a,b)=>(b.modifiedTime||'').localeCompare(a.modifiedTime||'')),markdown=files.filter(f=>/\.md$/i.test(f.name));
  // A prepared snapshot is a materialized view of the folder's sources. Read one,
  // rather than double-counting both the original record and its derived events.
  const prepared=snapshots[0],newerSource=prepared&&markdown.some(f=>f.modifiedTime&&prepared.modifiedTime&&f.modifiedTime>prepared.modifiedTime);if(newerSource)onProgress('Source records changed; rebuilding the timeline in your browser…');const selected=prepared&&!newerSource?[prepared]:markdown;if(!selected.length)throw new Error('No health-timeline.json snapshot or Markdown records in this folder.');const docs=[];
  for(const f of selected){if(Number(f.size)>4_000_000)throw new Error('A record exceeds the 4 MB limit.');onProgress('Reading '+f.name+'…');const revision=f.version||f.modifiedTime,cached=this.bodies.get(f.id);let text;if(revision&&cached?.revision===revision)text=cached.text;else{text=await this.get('/files/'+f.id,{alt:'media',supportsAllDrives:'true'});if(revision)this.bodies.set(f.id,{revision,text});}docs.push(/\.md$/i.test(f.name)?parseMarkdown(text,{name:f.name}):validateSnapshot(JSON.parse(text)));}
  return docs.length===1?docs[0]:mergeSnapshots(docs);
 }
 clear(){this.token=null;this.bodies.clear();}
}

