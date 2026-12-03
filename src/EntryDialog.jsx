import React, {useEffect,useRef,useState} from 'react';

export default function EntryDialog({title,label,initial='',secret=false,onClose,onSubmit}) {
  const dialog=useRef(null);
  const [value,setValue]=useState(initial),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{dialog.current.showModal();},[]);
  async function submit(e) {
    e.preventDefault();if(busy)return;
    setBusy(true);setError('');
    try {if(!(await onSubmit(value)))setError(secret?'앱 비밀번호와 메일 계정 주소를 확인해 주세요.':'저장하지 못했습니다. 다시 시도해 주세요.');}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <dialog ref={dialog} className="entry-dialog" aria-label={title} onCancel={e=>{e.preventDefault();if(!busy)onClose();}}>
    <form onSubmit={submit}><h2>{title}</h2>
      <label className="field">{label}<input autoFocus required maxLength={secret?1024:200} type={secret?'password':'text'}
        autoComplete={secret?'off':'name'} value={value} onChange={e=>setValue(e.target.value)}/></label>
      {error&&<p className="warning" role="alert">{error}</p>}
      <div className="inline"><button type="button" className="button" disabled={busy} onClick={onClose}>취소</button>
        <button className="button primary" disabled={busy||!value.trim()}>{busy?'저장 중…':secret?'등록 및 연결':'저장'}</button></div>
    </form>
  </dialog>;
}
