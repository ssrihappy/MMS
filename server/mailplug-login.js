import {spawn,execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync} from 'node:fs';
import {createConnection,createServer} from 'node:net';
import {mkdir,mkdtemp,rm,symlink,rename,readlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {isMailplugProfile,openMailplugAccount} from './mailplug-session.js';

const execute=promisify(execFile);
const headlessHost=()=>process.platform==='linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
export const serverViewerAvailable=()=>headlessHost() && process.getuid()!==0 &&
  ['/usr/bin/Xtigervnc','/usr/bin/xauth','/usr/bin/websockify','/usr/share/novnc/vnc.html','/opt/google/chrome/chrome'].every(existsSync);

// Only the service user and its SSH administrator can reach this display. Both
// the framebuffer and the HTTP/WebSocket viewer listen on private Unix sockets.
async function privateDisplay(directory) {
  if(!serverViewerAvailable()) throw Error('서버에 Chrome, tigervnc-standalone-server, xauth, novnc, websockify가 필요합니다.');
  const root=resolve(directory,'mailplug-login'),link=join(root,'view.sock');
  await mkdir(root,{recursive:true,mode:0o700});
  const dir=await mkdtemp(join(root,'session-')),rfb=join(dir,'rfb'),web=join(dir,'web'),auth=join(dir,'Xauthority');
  const children=[],connections=new Set();
  const relayPath=join(dir,'viewer');
  let notifyViewer;
  const viewerConnected=new Promise(resolve=>{notifyViewer=resolve;});
  const relay=createServer(client=>{
    const desktop=createConnection(rfb);
    connections.add(client);connections.add(desktop);
    client.on('error',()=>desktop.destroy());
    desktop.on('error',()=>client.destroy());
    client.once('close',()=>{connections.delete(client);desktop.destroy();});
    desktop.once('close',()=>{connections.delete(desktop);client.destroy();});
    desktop.once('connect',()=>{client.pipe(desktop).pipe(client);notifyViewer();});
  });
  async function close() {
    if(await readlink(link).catch(()=>null)===web)await rm(link,{force:true});
    for(const socket of connections)socket.destroy();
    if(relay.listening)await new Promise(resolve=>relay.close(resolve));
    for(const c of children.reverse())c.kill();
    await rm(dir,{recursive:true,force:true});
  }
  async function start(bin,args,socket) {
    const child=spawn(bin,args,{stdio:'ignore'});
    let error;child.on('error',e=>{error=e;});children.push(child);
    for(let n=0;n<100;n++) {
      if(error || child.exitCode!==null || child.signalCode)throw Error('서버 로그인 화면을 시작하지 못했습니다 ('+bin+').');
      if(existsSync(socket))return;
      await delay(50);
    }
    throw Error('서버 로그인 화면이 준비되지 않았습니다.');
  }
  try {
    const n=Array.from({length:32},(_,i)=>79+i).find(i=>!existsSync('/tmp/.X11-unix/X'+i) && !existsSync('/tmp/.X'+i+'-lock'));
    if(!n)throw Error('사용 가능한 서버 화면이 없습니다.');
    const display=':'+n;
    await execute('/usr/bin/xauth',['-f',auth,'add',display,'.',randomBytes(16).toString('hex')]);
    await start('/usr/bin/Xtigervnc',[display,'-geometry','1200x800','-depth','24','-auth',auth,'-nolisten','tcp',
      '-rfbport','-1','-rfbunixpath',rfb,'-rfbunixmode','0600','-SecurityTypes','None'],rfb);
    await new Promise((resolve,reject)=>{relay.once('error',reject);relay.listen(relayPath,resolve);});
    await start('/usr/bin/websockify',['--web=/usr/share/novnc','--auth-plugin=ExpectOrigin','--auth-source=http://127.0.0.1:65137',
      '--unix-listen='+web,'--unix-listen-mode=0600','--unix-target='+relayPath],web);
    const tmp=join(dir,'link');await symlink(web,tmp);await rename(tmp,link);
    return {env:{...process.env,DISPLAY:display,XAUTHORITY:auth},viewerConnected,close};
  } catch(e){await close();throw e;}
}

export function createDraftLogin(directory,launcher,{timeout=15*60000,displayFactory=headlessHost()?privateDisplay:null}={}) {
  const remote=!!displayFactory;
  let phase='idle',account=null,error=null,job,ctx,controller;
  const state=()=>({phase,account,error,remote,...(remote?{socket:resolve(directory,'mailplug-login/view.sock')}:{})});
  async function login(origin,target,signal) {
    let display,deadline;
    const interrupted=new Promise((_,reject)=>{
      const stop=()=>reject(Error('로그인 시간이 끝났습니다. Mailplug 로그인을 다시 열어 주세요.'));
      signal.addEventListener('abort',stop,{once:true});
      deadline=setTimeout(()=>controller.abort(),timeout);
    });
    interrupted.catch(()=>{});
    const work=async()=>{
      if(remote){
        display=await displayFactory(directory);
        phase='waiting';
        await Promise.race([display.viewerConnected,interrupted]);
      }
      if(signal.aborted)await interrupted;
      const options={channel:'chrome',chromiumSandbox:true,args:['--no-first-run','--disable-gpu','--renderer-process-limit=2','--disable-dev-shm-usage','--disk-cache-size=16777216']};
      const profile=resolve(directory,'mail-browser');
      ctx=await launcher.launchPersistentContext(profile,{...options,headless:false,env:display?.env,viewport:null});
      if(signal.aborted)await interrupted;
      const page=ctx.pages()[0] || await ctx.newPage();
      const matched=new Promise((resolve,reject)=>{
        ctx.on('response',async r=>{
          if(!isMailplugProfile(r)||!r.ok())return;
          try {
            if((await r.json()).emailAddress?.toLowerCase()===target)resolve();
            else phase='wrong_account';
          } catch(e){reject(e);}
        });
        ctx.once('close',()=>reject(Error('로그인 확인 전에 Chrome 창이 닫혔습니다. 다시 열어 주세요.')));
      });
      phase='waiting';
      // A successful SSO login can first land on the groupware home.
      page.on('framenavigated',f=>{
        if(f!==page.mainFrame())return;
        const u=new URL(f.url());
        if(u.origin===origin && ['/', '/home','/office/home'].includes(u.pathname))page.goto(origin+'/mail/draft').catch(()=>{});
      });
      await Promise.race([interrupted,Promise.all([matched,page.goto(origin+'/mail/draft',{waitUntil:'commit'})])]);
      phase='checking';
      await ctx.close();ctx=null;
      if(signal.aborted)await interrupted;
      ctx=await launcher.launchPersistentContext(profile,{...options,headless:true,args:[...options.args,'--restore-last-session']});
      await Promise.race([interrupted,openMailplugAccount(await ctx.newPage(),origin+'/mail/draft',target)]);
    };
    try{await work();}
    catch(e){error=e.message;}
    finally{
      clearTimeout(deadline);await ctx?.close().catch(()=>{});ctx=null;
      try{await display?.close();}catch(e){error||=e.message;}
      phase=error?'failed':'connected';job=null;
    }
  }
  return {state,get busy(){return !!job;},
    start(origin,target){
      if(job && target!==account)throw Error('다른 발신 계정의 로그인이 진행 중입니다.');
      if(!job){account=target;phase='starting';error=null;controller=new AbortController();job=login(origin,target,controller.signal);}
      return state();
    },
    async close(){if(job){controller.abort();await job;}}
  };
}
