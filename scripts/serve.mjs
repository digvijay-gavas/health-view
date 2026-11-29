import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {parseMarkdown} from '../src/model.js';
import {privatePath} from './ingest.mjs';
const args=process.argv.slice(2),port=Number(process.env.PORT||5187),root=resolve(fileURLToPath(new URL('../dist',import.meta.url))),history=args.includes('--history')?privatePath(args[args.indexOf('--history')+1]):null,key=randomBytes(32).toString('hex');
const privateHome=process.env.HEALTH_HOME?privatePath(process.env.HEALTH_HOME):join(process.env.LOCALAPPDATA||join(homedir(),'.local','share'),'HealthView');await mkdir(privateHome,{recursive:true,mode:0o700});
const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Content-Security-Policy':"default-src 'self'; script-src 'self' https://accounts.google.com; style-src 'self'; connect-src 'self' https://www.googleapis.com https://accounts.google.com; frame-src https://accounts.google.com; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"};
const server=createServer(async(req,res)=>{const send=(status,text,type='text/plain; charset=utf-8')=>{res.writeHead(status,{...headers,'Content-Type':type});res.end(text);};try{
 if(!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host))return send(403,'Local host required.');if(req.method!=='GET')return send(405,'Read only.');const path=new URL(req.url,'http://127.0.0.1').pathname;
 if(path==='/api/local-history'){const supplied=req.headers['x-health-preview'];if(!history||typeof supplied!=='string'||supplied.length!==key.length||!timingSafeEqual(Buffer.from(supplied),Buffer.from(key)))return send(403,'Private preview link required.');const text=await readFile(history,'utf8');return send(200,JSON.stringify(parseMarkdown(text,{name:history.split(/[\\/]/).at(-1)})),'application/json; charset=utf-8');}
 if(path!=='/'&&path!=='/index.html'&&!/^\/src\/[a-z-]+\.(js|css)$/.test(path))return send(404,'Not found.');const file=join(root,path==='/'?'index.html':path.slice(1));return send(200,await readFile(file),path.endsWith('.css')?'text/css; charset=utf-8':path.endsWith('.js')?'text/javascript; charset=utf-8':'text/html; charset=utf-8');
 }catch{send(404,'Resource unavailable.');}});
server.listen(port,'127.0.0.1',async()=>{await writeFile(join(privateHome,'preview-instance.json'),JSON.stringify({port,pid:process.pid,key:history?key:null}),{mode:0o600});console.log('Health View: http://127.0.0.1:'+port+'/');});

