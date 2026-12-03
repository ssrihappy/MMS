import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve, delimiter, isAbsolute } from 'node:path';
import { homedir } from 'node:os';

const binaries = { claude:'claude', gemini:'agy' };
export const isNativeAI = provider => Object.hasOwn(binaries, provider);
function executable(provider) {
  if (!isNativeAI(provider)) throw Error('지원하지 않는 로그인입니다.');
  const name = binaries[provider] + (process.platform === 'win32' ? '.exe' : '');
  const directories = [...(process.env.PATH || '').split(delimiter), join(homedir(),'.local','bin')];
  if (process.env.LOCALAPPDATA) directories.push(join(process.env.LOCALAPPDATA,'agy','bin'));
  return directories.filter(d=>isAbsolute(d)).map(d=>join(d,name)).find(existsSync);
}

export function createNativeAI(directory) {
  const cwd = resolve(directory,'ai-work');
  mkdirSync(cwd,{recursive:true});
  const status = Object.fromEntries(Object.keys(binaries).map(p=>[p,{installed:!!executable(p),connected:false}]));
  function run(file,args,{input='',timeout=15000,env}={}) {
    return new Promise((resolve,reject)=>{
      const child=execFile(file,args,{cwd,timeout,env,windowsHide:true,maxBuffer:2*1024*1024,encoding:'utf8'},(error,stdout)=>{
        if(error) reject(Error('공식 CLI 요청이 실패했습니다. 계정 로그인, 모델과 사용 한도를 확인해 주세요.'));
        else resolve(stdout.trim());
      });
      child.stdin.on('error',()=>{});
      child.stdin.end(input);
    });
  }
  async function check(provider) {
    const file=executable(provider);
    status[provider].installed=!!file;
    try {
      if (!file) throw Error(provider==='claude'?'Claude Code CLI를 설치해 주세요.':'Google Antigravity CLI(agy)를 설치해 주세요.');
      let models;
      if (provider==='claude') {
        const auth=JSON.parse(await run(file,['auth','status','--json']));
        if (!auth.loggedIn || auth.authMethod!=='claude.ai') throw Error('Claude 로그인 버튼에서 Claude 계정으로 인증해 주세요.');
        models=['sonnet','opus','haiku'].map(id=>({id,name:id}));
      } else {
        const output=await run(file,['models']);
        models=output.split(/\r?\n/).map(line=>/^\s*(gemini-[\w.-]+)(?:\s+(.+))?\s*$/i.exec(line))
          .filter(Boolean).map(([,id,name])=>({id,name:name?.trim()||id}));
        if (!models.length) throw Error('Antigravity에서 로그인과 사용 가능한 Gemini 모델을 확인해 주세요.');
      }
      status[provider].connected=true;
      return models;
    } catch (error) {
      status[provider].connected=false;
      throw error;
    }
  }
  async function login(provider) {
    const file=executable(provider);
    if(!file)throw Error('설치 안내에서 공식 CLI를 설치한 뒤 다시 시도해 주세요.');
    if(process.platform!=='win32')throw Error(provider==='claude'?'터미널에서 claude auth login을 실행해 주세요.':'터미널에서 agy를 실행해 로그인해 주세요.');
    const args=provider==='claude'?" -ArgumentList 'auth','login','--claudeai'":'';
    await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop'; Start-Process -WindowStyle Normal -FilePath $env:MMS_SIGNIN_PROGRAM -WorkingDirectory $env:MMS_SIGNIN_DIRECTORY"+args],
      {env:{...process.env,MMS_SIGNIN_PROGRAM:file,MMS_SIGNIN_DIRECTORY:cwd}});
    return {ok:true};
  }
  async function text(provider,model,instruction,data,effort='auto') {
    const file=executable(provider);
    if(!file)throw Error('이 PC에서 AI CLI를 찾을 수 없습니다.');
    if(!model || model.startsWith('-') || /[\r\n\0]/.test(model))throw Error('사용할 모델을 확인해 주세요.');
    let output;
    if(provider==='claude') {
      const args=['-p','--safe-mode','--tools','','--strict-mcp-config','--disable-slash-commands',
        '--no-session-persistence','--model',model,'--system-prompt',instruction];
      if (effort!=='auto') args.push('--effort',effort);
      output=await run(file,args,{input:JSON.stringify(data),timeout:120000});
    } else {
      const permissions={deny:['read_file(*)','write_file(*)','command(*)','read_url(*)','execute_url(*)','mcp(*)']};
      const args=['--input-format','stream-json','--output-format','stream-json','--model',model,
        '--disable-slash-commands','--sandbox','--settings',JSON.stringify({toolPermission:'strict',permissions})];
      if (effort!=='auto') args.push('--effort',effort);
      const input=JSON.stringify({event:'user',message:{content:instruction+'\n'+JSON.stringify(data)}})+'\n';
      const stream=await run(file,args,{input,timeout:120000});
      const result=stream.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)).findLast(event=>event.event==='result')?.result;
      if(result?.status!=='SUCCESS')throw Error('Antigravity가 응답을 완료하지 못했습니다. 연결과 모델을 확인해 주세요.');
      output=result.response?.trim();
    }
    if(!output)throw Error('AI 응답이 비어 있습니다.');
    return output;
  }
  return {status,check,login,text};
}
