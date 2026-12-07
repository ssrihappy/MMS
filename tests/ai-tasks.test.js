import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createStore,mailboxStore} from '../server/store.js';
import {classifyInbox} from '../server/mail-classification.js';
import {draftContent,translateDraft} from '../server/draft-content.js';
import {createAI} from '../server/ai.js';
import {modelChoices,taskConfig} from '../shared/ai-tasks.js';

test('classification, composition and translation use their assignments and preserve concurrent manual edits',async()=>{
  const store=createStore(mkdtempSync(join(tmpdir(),'mms-ai-tasks-'))),ws=mailboxStore(store,'owner@example.test');
  const config={provider:'strata',openaiModel:'draft-model',claudeModel:'sonnet',geminiModel:'gemini-4-hydrogen-low',
    aiAssignments:{classification:'claude',writing:'openai',other:'gemini'},aiEfforts:{claude:'medium',openai:'high'},maxSyncMessages:10};
  const calls=[];
  const ai={available:()=>true,async text(s,_prompt,data){
    calls.push([s.provider,s.model,s.effort]);
    if (data.messages) {
      ws.put('threads',{...ws.get('threads','a'),classificationPending:false,category:'수동'});
      return JSON.stringify({messages:data.messages.map(m=>({n:m.n,category:'회신 필요'}))});
    }
    return JSON.stringify({subjects:['일정 확인'],subject:'Meeting',body:'내용'});
  }};
  try {
    for(const id of ['a','b'])ws.put('threads',{id,receivedAt:new Date().toISOString(),body:'확인해 주세요.',category:'참고',classificationPending:true});
    await classifyInbox(ws,ai,config);await classifyInbox(ws,ai,config);
    assert.equal(ws.get('threads','a').category,'수동');
    assert.equal(ws.get('threads','b').category,'회신 필요');
    await draftContent({ai,config,prompt:'작성'});
    await translateDraft({ai,config,language:'en',subject:'번역',body:'내용'});
    assert.deepEqual(calls,[['claude','sonnet','medium'],['openai','draft-model','high'],['openai','draft-model','high']]);
    assert.equal(taskConfig(config,'other').model,config.geminiModel);
    const [group]=modelChoices('gemini',['low','high'].map(e=>({id:'gemini-4-hydrogen-'+e,name:'Hydrogen ('+e+')'})));
    assert.deepEqual(group.efforts,['low','high']);assert.equal(group.variants.high,'gemini-4-hydrogen-high');
  } finally {store.db.close();}
});

test('OpenAI requests contain the selected model and supported reasoning level',async()=>{
  let payload;
  const ai=createAI({oauth:{accessToken:async()=>'fixture'},fetcher:async(url,options)=>{
    if(url.endsWith('/models'))return Response.json({models:[{slug:'gpt-fixture',visibility:'list',supported_reasoning_levels:[{effort:'low'},{effort:'high'}]}]});
    payload=JSON.parse(options.body);
    return new Response('data: {"type":"response.output_text.delta","delta":"ok"}\n\ndata: {"type":"response.completed"}\n\n');
  }});
  const config={provider:'openai',openaiModel:'gpt-fixture',effort:'high'};
  assert.deepEqual((await ai.models(config))[0].efforts,['low','high']);
  assert.equal(await ai.text(config,'test',{}),'ok');assert.equal(payload.model,'gpt-fixture');assert.deepEqual(payload.reasoning,{effort:'high'});
});
