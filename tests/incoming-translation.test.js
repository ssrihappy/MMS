import test from 'node:test';
import assert from 'node:assert/strict';
import { translateIncomingMail } from '../server/draft-content.js';

const settings = {provider:'openai', strataModel:'local-test', aiAssignments:{writing:'strata'}};

test('incoming translation uses the writing model and sends just the subject and body', async () => {
  const thread = Object.freeze({subject:'Schedule', body:'Line one.\n\nLine two.', email:'sender@example.test', attachments:[{name:'private.pdf'}]});
  const ai = {
    available:config => config.provider === 'strata' && config.model === 'local-test',
    async text(config, instruction, input) {
      assert.match(instruction,/한국어/);
      assert.deepEqual(input,{subject:thread.subject,body:thread.body});
      return JSON.stringify({subject:'일정',body:'첫 문장.\n\n두 번째 문장.'});
    },
  };
  assert.deepEqual(await translateIncomingMail(ai,settings,thread),{subject:'일정',body:'첫 문장.\n\n두 번째 문장.'});
  assert.equal(thread.body,'Line one.\n\nLine two.');
});

test('translation preserves all segments and handles mail with an empty subject or body', async () => {
  let calls=0;
  const ai={available:()=>true,async text(_config,_instruction,part){calls++;return JSON.stringify(part);}};
  const body=('A line with emoji 📩 and a link https://example.test/meeting.\n\n').repeat(65).trim();
  for(const source of [{subject:'',body},{subject:'Message without text',body:''}]) {
    assert.deepEqual(await translateIncomingMail(ai,settings,source),source);
  }
  assert.ok(calls>2);
  await assert.rejects(translateIncomingMail(ai,settings,{subject:'',body:'  '}),/번역할 제목/);
});

test('an unavailable model or a partial response leaves the original available', async () => {
  const thread={subject:'Schedule',body:'Please confirm.'};
  await assert.rejects(translateIncomingMail({available:()=>false},settings,thread),/모델을 선택/);
  for(const output of ['incomplete JSON','{"subject":"일정","body":""}']) {
    await assert.rejects(translateIncomingMail({available:()=>true,text:async()=>output},settings,thread),/다시 시도/);
  }
});
