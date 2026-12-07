import test from 'node:test';
import assert from 'node:assert/strict';
import { draftContent, translateDraft } from '../server/draft-content.js';

test('reply suggestions retain the thread subject and apply the saved closing once',async()=>{
  const ai={available:()=>true,text:async()=>JSON.stringify({subjects:['견적 일정 회신','납기 확인'],body:'자료를 보냅니다.\n\n감사합니다.\n작성자 드림'})};
  const result=await draftContent({ai,config:{name:'작성자'},prompt:'자료 전달',thread:{subject:'RE: 견적 문의'}});
  assert.equal(result.body,'자료를 보냅니다.\n\n감사합니다.\n\n작성자 드림');
  assert.deepEqual(result.subjectSuggestions,['RE: 견적 문의','견적 일정 회신','납기 확인']);
  assert.equal(result.subject,'RE: 견적 문의');
});

test('template drafts support an empty signature and repeatable name placeholders',async()=>{
  const make=signature=>draftContent({ai:{available:()=>false},prompt:'회의 자료 요청',config:{name:'A$&',signature}});
  const empty=await make('');
  assert.equal(empty.subject,'회의 자료 요청');assert.doesNotMatch(empty.body,/드림/);
  const custom=await make('{계정이름}\n연락처 · {계정이름}');
  assert.ok(custom.body.endsWith('\n\nA$&\n연락처 · A$&'));
});

test('foreign-language drafts use Humanizer and localize the default closing',async()=>{
  for (const [language,label,closing] of [['en','영어','Best regards,'],['ja','일본어','よろしくお願いいたします。'],['zh-CN','중국어(간체)','谢谢！']]) {
    const ai={available:()=>true,text:async(config,instruction,input)=>{
      assert.ok(instruction.includes('모두 '+label+'로 작성'));
      assert.match(instruction,/Humanizer/);
      assert.equal(input.signature,'감사합니다.\n\nKim 드림');
      return JSON.stringify({subjects:['A'],body:'B',signature:closing+'\nKim'});
    }};
    const result=await draftContent({ai,config:{name:'Kim'},language,prompt:'회신',thread:{subject:'원제목'}});
    assert.deepEqual(result.subjectSuggestions,['RE: 원제목','A']);
    assert.ok(result.body.includes(closing));
    assert.ok(result.body.endsWith('Kim'));
  }
});

test('custom signatures are translated with new and existing drafts; edited or removed closings use the editor text',async()=>{
  const config={name:'테스트 작성자',signature:'감사합니다.\n\n연구팀\n{계정이름} 드림\nteam@example.test'};
  const signature='감사합니다.\n\n연구팀\n테스트 작성자 드림\nteam@example.test';
  const translated='Best regards,\n\nTest Author\nResearch Team\nteam@example.test';
  const input={config,language:'en',subject:'일정',prompt:'회의 일정 문의',
    ai:{available:()=>true,text:async(_config,instruction,data)=>{
      assert.equal(data.signature,signature);
      assert.ok(!data.body?.includes('연구팀'));
      return JSON.stringify({subject:'Meeting',subjects:['Meeting'],body:'When can we meet?',signature:translated});
    }}};
  for (const result of [await draftContent(input),await translateDraft({...input,body:'언제 만날까요?\r\n\r\n'+signature.replaceAll('\n','\r\n')})]) {
    assert.equal(result.body,'When can we meet?\n\n'+translated);
  }
  const missing={available:()=>true,text:async()=>JSON.stringify({subject:'Meeting',subjects:['Meeting'],body:'Hello'})};
  await assert.rejects(draftContent({...input,ai:missing}),/고정 문구 번역/);
  await assert.rejects(translateDraft({...input,body:'문의\n\n'+signature,ai:missing}),/고정 문구 번역/);
  for (const body of ['문의','문의\n\n기획팀 올림','When can we meet?\n\n'+translated]) {
    const ai={available:()=>true,text:async(_config,instruction,data)=>{
      assert.equal(data.body,body);assert.equal(data.signature,undefined);
      assert.match(instruction,/본문에 있는 서명도 함께 번역/);
      return JSON.stringify({subject:'件名',body:'翻訳結果'});
    }};
    assert.equal((await translateDraft({...input,ai,body,language:'ja'})).body,'翻訳結果');
  }
});

test('unsupported languages, offline translation and incomplete responses fail explicitly',async()=>{
  const args={ai:{available:()=>false},config:{name:'Kim'},prompt:'일정 문의',subject:'제목',body:'본문'};
  for (const action of [draftContent,translateDraft]) {
    await assert.rejects(action({...args,language:'fr'}),/언어/);
    await assert.rejects(action({...args,language:'en'}),/AI를 연결/);
  }
  await assert.rejects(translateDraft({...args,language:'ja',ai:{available:()=>true,text:async()=>'{"subject":"A"}'}}),/본문/);
});
