export const TYPES=['symptom','test','treatment','consultation','followup','context'];
const months={jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12};
const iso=(y,m,d)=>`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
export function validDate(s){if(!/^\d{4}-\d{2}-\d{2}$/.test(s||''))return false;const date=new Date(s+'T12:00:00Z');return Number.isFinite(+date)&&date.toISOString().slice(0,10)===s;}
export function dateInfo(heading,year){
 heading=heading.replace(/\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/gi,m=>({jan:'January',feb:'February',mar:'March',apr:'April',jun:'June',jul:'July',aug:'August',sep:'September',oct:'October',nov:'November',dec:'December'}[m.toLowerCase()]));
 let m=heading.match(/(\d{1,2})(?:[–-](\d{1,2}))?\s+(January|February|March|April|May|June|July|August|September|October|November|December)(?:\s+(20\d{2}))?/i);
 if(m){const y=+(m[4]||year),month=months[m[3].slice(0,3).toLowerCase()],start=iso(y,month,+m[1]),end=iso(y,month,+(m[2]||m[1]));if(validDate(start)&&validDate(end))return {start,end,precision:m[2]?'range':'day',dateLabel:heading.match(/^[^:]+/)?.[0]||heading};}
 m=heading.match(/(September|October|November|December|January|February|March|April|May|June|July|August)(?:[–-](September|October|November|December|January|February|March|April|May|June|July|August))?(?:\s+(20\d{2}))?/i);
 if(m){const y=+(m[3]||year),a=months[m[1].slice(0,3).toLowerCase()],b=months[(m[2]||m[1]).slice(0,3).toLowerCase()];return {start:iso(y,a,1),end:iso(y,b,new Date(Date.UTC(y,b,0)).getUTCDate()),precision:'approximate',dateLabel:m[0]+' · approximate window'};}
 return {start:null,end:null,precision:'undated',dateLabel:'Date not supplied'};
}
function classify(text,section){const s=(section+' '+text).toLowerCase();if(/outstanding|follow.up|recommended|recheck/.test(section.toLowerCase()))return 'followup';if(/consultation|second opinion|neurologist|clinician/.test(section.toLowerCase()))return /injection|mecomore|iron supplement|thiorok|pegab|meganeuron|trinurogab|medicine|dosing|b12 from/.test(text.toLowerCase())?'treatment':'consultation';if(/laboratory|repeat test|october$|november \(/.test(section.toLowerCase()))return 'test';if(/symptom|onset|sensation|back and bowel|lower.back/.test(section.toLowerCase()))return 'symptom';if(/injection|prescrib|medicine|supplement/.test(s))return 'treatment';return 'context';}
export function eventStatus(text,type){if(/not taken|not confirmed|use not confirmed|start date.*not confirmed|attendance.*not confirmed/i.test(text))return 'Unconfirmed';if(type==='treatment'&&(/started during|received|completed|\btook\b|five B12 injections over/i.test(text)))return 'Use reported';if(type==='test')return 'Source-reported finding';if(type==='treatment'&&/prescrib|once daily|discontinue|regimen|five days|15 days/i.test(text))return 'Prescribed · use unconfirmed';if(type==='followup')return 'Follow-up discussed';if(/possibilit|possible|not established|cannot be excluded|discussed/i.test(text))return 'Discussed · not established';return type==='test'?'Source-reported result':'Patient-reported';}
const titleOf=s=>{const t=s.replace(/\*\*/g,'').replace(/^[-*] /,'');return t.length>94?t.slice(0,91).replace(/\s+\S*$/,'')+'…':t;};
const cell=s=>s.trim().replace(/\*\*/g,'');
export function parseMarkdown(text,{name='Imported history'}={}){
 if(typeof text!=='string'||text.length>4_000_000)throw new Error('Choose a Markdown record smaller than 4 MB.');
 const year=+(text.match(/Compiled.*?(20\d{2})/i)?.[1]||text.match(/20\d{2}/)?.[0]||new Date().getFullYear());
 const events=[],labs=[];let section='Background',date=dateInfo('',year),id=0;const source={name,text};
 function add(body,overrides={}){const type=overrides.type||classify(body,section);events.push({id:'event-'+(++id),type,title:titleOf(body),body,section,...date,status:eventStatus(body,type),source:name,...overrides});}
 const lines=text.split(/\r?\n/);let paragraph=[];
 const flush=()=>{if(paragraph.length){add(paragraph.join(' '));paragraph=[];}};
 for(let i=0;i<lines.length;i++){
  const line=lines[i].trim(),heading=line.match(/^(#{2,3})\s+(.+)/);
  if(heading){flush();section=heading[2];date=dateInfo(section,year);continue;}
  if(/^# |^\*\*Compiled|^Source:/.test(line)){flush();continue;}
  if(line.startsWith('|')){
   flush();const table=[];while(i<lines.length&&lines[i].trim().startsWith('|')){table.push(lines[i].trim().slice(1,-1).split('|').map(cell));i++;}i--;
   const headers=table[0],rows=table.slice(2);
   if(headers[0]?.toLowerCase()==='test')for(let c=1;c<headers.length;c++){
    const reportDate=dateInfo(headers[c],year),measurements=[];
    for(const row of rows){const raw=row[c];if(!raw||/^[—–-]$/.test(raw))continue;const unit=row[0].match(/\(([^)]+)\)\s*$/)?.[1]||'',metric=row[0].replace(/\s*\([^)]*\)\s*$/,'');const number=Number(raw.replace(/[~,]/g,''));const item={metric,unit,raw,value:Number.isFinite(number)&&!/[<>]/.test(raw)?number:null,date:reportDate.start,qualifier:raw.startsWith('~')?'approximate':/[<>]/.test(raw)?'bounded':'reported'};item.source=name;measurements.push(item);labs.push(item);}
    add('Laboratory report · '+headers[c],{...reportDate,type:'test',title:'Laboratory report',status:'Source-reported results',measurements,body:measurements.map(m=>`${m.metric}: ${m.raw} ${m.unit}`).join('\n')});
   }else if(headers[0]?.toLowerCase()==='medicine')for(const row of rows)add(row.map((v,j)=>headers[j]+': '+v).join('\n'),{type:'treatment',title:row[0],status:/discontinue/i.test(row.join(' '))?'Discontinuation prescribed':'Prescribed · use unconfirmed'});
   else add([headers.join(' · '),...rows.map(r=>r.join(' · '))].join('\n'));
   continue;
  }
  if(/^[-*] /.test(line)){flush();add(line.slice(2));continue;}
  if(!line){flush();continue;}if(!line.startsWith('#'))paragraph.push(line);
 }
 flush();if(!events.length)throw new Error('No facts or events were found in this record.');
 return validateSnapshot({version:1,kind:'health.timeline',compiledAt:new Date().toISOString(),sources:[source],events,labs});
}
export function validateSnapshot(doc){
 if(doc?.version!==1||doc.kind!=='health.timeline'||!Array.isArray(doc.events)||doc.events.length>10000||!Array.isArray(doc.sources)||!Array.isArray(doc.labs))throw new Error('Unsupported Health View snapshot.');
 const ids=new Set();for(const e of doc.events){if(!e.id||ids.has(e.id)||!TYPES.includes(e.type)||typeof e.body!=='string'||typeof e.title!=='string'||!['day','range','approximate','undated'].includes(e.precision)||e.start&&!validDate(e.start)||e.end&&!validDate(e.end)||Boolean(e.start)!==Boolean(e.end)||e.start&&e.end<e.start||e.precision==='undated'&&e.start||e.precision!=='undated'&&!e.start)throw new Error('A timeline event has an invalid date or structure.');if(typeof e.source!=='string'||typeof e.status!=='string'||typeof e.section!=='string'||e.measurements&&!Array.isArray(e.measurements))throw new Error('Invalid event provenance.');if(e.measurements)for(const m of e.measurements)if(typeof m.metric!=='string'||typeof m.raw!=='string'||typeof m.unit!=='string')throw new Error('Invalid event measurement.');ids.add(e.id);}
 for(const s of doc.sources)if(typeof s.name!=='string'||typeof s.text!=='string')throw new Error('Invalid source record.');
 for(const l of doc.labs)if(typeof l.metric!=='string'||typeof l.raw!=='string'||typeof l.unit!=='string'||!validDate(l.date)||l.value!==null&&!Number.isFinite(l.value))throw new Error('Invalid laboratory observation.');return doc;
}
export function filteredEvents(doc,{type='all',search=''}={}){const q=search.toLowerCase().trim();return doc.events.filter(e=>(type==='all'||e.type===type)&&(!q||(e.title+' '+e.body+' '+e.section).toLowerCase().includes(q)));}
export function timelineBins(events,zoom=1){
 const dated=events.filter(e=>e.start).sort((a,b)=>a.start.localeCompare(b.start)),bins=new Map();
 for(const e of dated){const date=new Date(e.start+'T12:00:00Z');if(zoom===0)date.setUTCDate(1);if(zoom===1)date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);const key=date.toISOString().slice(0,10);if(!bins.has(key))bins.set(key,{date:key,events:[]});bins.get(key).events.push(e);}
 return [...bins.values()];
}
export function mergeSnapshots(docs){const sources=[],events=[],labs=[],seen=new Set();for(const [index,d]of docs.entries()){validateSnapshot(d);const fresh=[];for(const s of d.sources){const key=s.name+'\n'+s.text;if(seen.has(key))continue;seen.add(key);sources.push(s);fresh.push(s.name);}if(!fresh.length)continue;events.push(...d.events.filter(e=>fresh.includes(e.source)).map(e=>({...e,id:index+'-'+e.id})));labs.push(...d.labs.filter(l=>!l.source||fresh.includes(l.source)));}return validateSnapshot({version:1,kind:'health.timeline',compiledAt:new Date().toISOString(),sources,events,labs});}
export function labSeries(labs){const groups=new Map();for(const l of labs){const key=JSON.stringify([l.metric,l.unit]);if(!groups.has(key))groups.set(key,{key,metric:l.metric,unit:l.unit,readings:[]});groups.get(key).readings.push(l);}return [...groups.values()];}
