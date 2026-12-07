import {initialMailWindow} from './mail-history.js';

// IMAP UIDs are ordered within a single UIDVALIDITY generation.
export async function imapBatch(client,workspace,folder,box,since,limit,now=Date.now()) {
  const id='imap-cursor:'+folder, validity=String(box.uidValidity);
  let cursor=workspace.get('meta',id);
  if (cursor?.validity!==validity) {
    const cutoff=cursor?.pending?.length ? cursor.cutoff : cursor?.checkedAt ? Math.max(since,Math.min(now-initialMailWindow,cursor.checkedAt)) : since;
    // Capture the upper UID before searching by date, even if the date search is empty.
    // Otherwise an old mailbox with no recent mail would be treated as entirely new.
    let upper=Number(box.uidNext)-1;
    if (!Number.isSafeInteger(upper) || upper<0) {
      const last=await client.search({uid:'*'},{uid:true});
      if (!Array.isArray(last)) throw Error('IMAP 메일 번호를 읽지 못했습니다.');
      upper=last.reduce((max,uid)=>Math.max(max,uid),0);
    }
    const result=upper?await client.search({since:new Date(cutoff),uid:'1:'+upper},{uid:true}):[];
    if (!Array.isArray(result)) throw Error('IMAP 메일 목록을 읽지 못했습니다.');
    const pending=result.filter(uid=>uid<=upper).sort((a,b)=>b-a);
    cursor={id,validity,cutoff,pending,uid:upper};
    workspace.put('meta',cursor);
  }
  const initial=cursor.pending?.length>0;
  let uids;
  if (initial) uids=cursor.pending;
  else if (box.uidNext && Number(box.uidNext)<=cursor.uid+1) uids=[];
  else {
    const result=await client.search({uid:(cursor.uid+1)+':*'},{uid:true});
    if (!Array.isArray(result)) throw Error('IMAP 메일 목록을 읽지 못했습니다.');
    // The star can resolve to the previous UID when no new mail exists.
    uids=result.filter(uid=>uid>cursor.uid).sort((a,b)=>a-b);
  }
  const batch=uids.slice(0,limit);
  return {uids:batch,initial,cutoff:cursor.cutoff,remaining:uids.length-batch.length,commit(){
    if (!batch.length && cursor.checkedAt) return;
    workspace.put('meta',{...cursor,pending:initial?uids.slice(batch.length):[],
      uid:initial?cursor.uid:batch.at(-1) ?? cursor.uid,checkedAt:now});
  }};
}
