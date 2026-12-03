import { gmailMessageUrl, mailplugSearchUrl, webmailMessageUrl } from './original-view.js';

const hour=3_600_000, day=24*hour, koreaOffset=9*hour;
const dateLabel=time=>new Date(time+koreaOffset).toISOString().slice(0,10);

function plain(value,limit) {
  const compact=String(value || '').replace(/\s+/g,' ').trim();
  const clipped=compact.length>limit ? compact.slice(0,limit-1)+'…' : compact;
  return clipped.replace(/[\\`*_~|\[\]<>]/g,'\\$&');
}

function mailLink(box,thread,inbox,port) {
  const local='http://127.0.0.1:'+port+'/?thread='+encodeURIComponent(thread.id);
  let href,label='메일 열기';
  if (box.provider==='gmail' && thread.messageId) {
    href=gmailMessageUrl(box.account,thread.messageId);
  } else if (box.provider==='mailplug') {
    href=webmailMessageUrl(thread.sourceUrl,inbox);
    if (!href && thread.subject) {
      href=mailplugSearchUrl(inbox,thread.subject);
      label='웹메일에서 제목 검색';
    }
  }
  if (!href || href.length>1200) {href=local;label='MMS에서 열기';}
  return '['+label+']('+href.replaceAll('(','%28').replaceAll(')','%29')+')';
}

function messages(boxes,start,end,slot,inbox,port) {
  const rows=[];
  for (const box of boxes) {
    for (const t of box.workspace.list('threads')) {
      const received=Date.parse(t.receivedAt);
      if (t.demo || t.state!=='open' || !(received>=start && received<end)) continue;
      const sender=plain(t.sender || t.email || '발신자 미상',64);
      const account=boxes.length>1 && box.account?' · '+plain(box.account,100):'';
      const summary=plain(t.summary || t.body,200);
      rows.push({received,text:`**${plain(t.subject || '(제목 없음)',120)}** · ${sender}${account}\n${summary ? summary+'\n' : ''}${mailLink(box,t,inbox,port)}`});
    }
  }
  rows.sort((a,b)=>b.received-a.received);
  const header=`${slot===9?'오전 9시 · 전일':'오후 5시 · 당일'} 미처리 메일 | ${dateLabel(start)} | ${rows.length}건`;
  if (!rows.length) return [header+'\n미처리 메일이 없습니다.'];
  const pages=[];
  let page=header;
  for (const row of rows) {
    if (page.length+row.text.length+2>3950) {pages.push(page);page=header;}
    page+='\n\n'+row.text;
  }
  pages.push(page);
  return pages.length===1 ? pages : pages.map((p,i)=>p.replace(header,header+` (${i+1}/${pages.length})`));
}

export function createDiscordDigest({discord,store,receiveBoxes,inbox,port,now=Date.now}) {
  let busy=false;
  return async function tick() {
    const connection=discord.connection();
    if (busy || !connection) return;
    busy=true;
    try {
      const time=now();
      const midnight=Math.floor((time+koreaOffset)/day)*day-koreaOffset;
      for (const slot of [9,17]) {
        const scheduled=midnight+slot*hour;
        if (time<scheduled || connection.since>scheduled) continue;
        const id=String(slot);
        let job=store.get('discord-digests',id);
        if (job?.scheduled!==scheduled || job.connectionId!==connection.id) {
          const start=slot===9?midnight-day:midnight;
          job=store.put('discord-digests',{id,scheduled,connectionId:connection.id,next:0,
            pages:messages(receiveBoxes(),start,slot===9?midnight:scheduled+1,slot,inbox(),port)});
        }
        if (!job.pages) continue;
        while (job.pages && job.next<job.pages.length) {
          if (discord.connection()?.id!==connection.id) return;
          await discord.send(job.pages[job.next]);
          job.next++;
          if (job.next===job.pages.length) delete job.pages;
          store.put('discord-digests',job);
        }
      }
    } finally {busy=false;}
  };
}
