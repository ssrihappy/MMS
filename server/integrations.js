import { randomUUID } from 'node:crypto';

function webhookUrl(value) {
  if (typeof value!=='string' || !/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(value))
    throw Error('올바른 Discord Webhook URL을 등록해 주세요.');
  return value;
}

export function createDiscord(vault,fetcher=fetch) {
  const connection=()=>vault.get('discord');
  return {
    connection,
    async connect(value) {
      const url=webhookUrl(value.trim());
      if (connection()?.url!==url) await vault.set('discord',{url,id:randomUUID(),since:Date.now()});
    },
    disconnect:()=>vault.set('discord',null),
    async send(content) {
      const url=webhookUrl(connection()?.url);
      const r=await fetcher(url+'?wait=true',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({embeds:[{title:'MMS 메일 비서',description:content.slice(0,4000),color:3303139}],allowed_mentions:{parse:[]}}),
        signal:AbortSignal.timeout(15000)});
      if (!r.ok) throw Error(`Discord 전송 실패 (${r.status})`);
    },
  };
}
