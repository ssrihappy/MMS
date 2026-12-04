import {mailProviders} from '../shared/mail-providers.js';

export function mailAccounts(store) {
  const key='mail-accounts';
  let state=store.get('meta',key);
  if (!state) {
    const email=store.get('meta','pop3-account')?.account || '';
    state=store.put('meta',{id:key,accounts:email?[{email,provider:'mailplug',receive:true}]:[],sender:email});
  }
  function save(accounts,sender) {state=store.put('meta',{id:key,accounts,sender});}
  function get(email) {return state.accounts.find(row=>row.email===email);}
  function validate(provider,email) {
    if (!Object.hasOwn(mailProviders,provider)) throw Error('메일 서비스를 선택해 주세요.');
    if ((provider==='naver' && !/@naver\.com$/.test(email)) || (/@(?:gmail|googlemail)\.com$/.test(email) && provider!=='gmail') ||
        (/@naver\.com$/.test(email) && provider!=='naver')) throw Error('메일 주소와 서비스를 확인해 주세요.');
    if (get(email) && get(email).provider!==provider) throw Error('이미 다른 서비스로 등록된 주소입니다.');
  }
  function roles(input) {
    for (const key of ['receive','send']) if (input[key]!==undefined && typeof input[key]!=='boolean') throw Error('수신·발신 선택을 확인해 주세요.');
  }
  function update(email,provider,input) {
    roles(input);validate(provider,email);
    const existing=get(email);
    const row={email,provider,receive:input.receive ?? existing?.receive ?? true,access:input.access ?? existing?.access ?? 'password'};
    if (!['password','web','manual'].includes(row.access)) throw Error('메일 연결 방식을 확인해 주세요.');
    const send=input.send ?? (existing?state.sender===email:state.accounts.length===0);
    save(existing?state.accounts.map(a=>a.email===email?row:a):[...state.accounts,row],send?email:state.sender===email?'':state.sender);
  }
  return {get,validate,roles,update,get sender(){return state.sender;},get list(){return state.accounts;},
    remove(email){save(state.accounts.filter(a=>a.email!==email),state.sender===email?'':state.sender);}};
}
