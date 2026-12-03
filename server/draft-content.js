import {taskConfig} from '../shared/ai-tasks.js';
import { readFileSync } from 'node:fs';
import { renderSignature } from '../shared/signature.js';
import { translationLanguages } from '../shared/draft-languages.js';
const humanizer = readFileSync(new URL('./skills/humanizer/SKILL.md', import.meta.url), 'utf8');
const cleanSubject = value => typeof value === 'string' ? value.replace(/[\r\n\0]+/g,' ').trim().slice(0,180) : '';

function targetLanguage(code) {
  if (typeof code !== 'string' || !Object.hasOwn(translationLanguages,code)) throw Error('번역할 언어를 확인해 주세요.');
  return translationLanguages[code];
}

const signatureInstruction='서명의 감사 인사, 맺음말, 회사명, 직함과 이름까지 대상 언어에 자연스럽게 옮기세요. 회사와 사람은 제공된 표기가 있으면 사용하고 없으면 음역하세요. 이메일 주소, 전화번호, URL은 그대로 유지하세요.';

function translatedSignature(content) {
  if (typeof content?.signature!=='string' || !content.signature.trim()) throw Error('고정 문구 번역을 받지 못했습니다. 다시 시도해 주세요.');
  return content.signature.replace(/\r\n?/g,'\n').trim();
}

function signedBody(body,signature) {
  const lines=body.trim().replace(/\r\n?/g,'\n').split('\n');
  if (!signature) return lines.join('\n');
  // A model can still supply the closing. Replace matching trailing lines with the saved formatting.
  const closing=signature.split('\n').map(line=>line.trim()).filter(Boolean);
  for (let count=closing.length;count>0;count--) {
    let cursor=lines.length;
    for (let i=count-1;i>=0;i--) {
      while (cursor && !lines[cursor-1].trim()) cursor--;
      if (!cursor || lines[cursor-1].trim()!==closing[i]) break;
      cursor--;
      if (i===0) return [lines.slice(0,cursor).join('\n').trimEnd(),signature].filter(Boolean).join('\n\n');
    }
  }
  return lines.join('\n')+'\n\n'+signature;
}

function parseContent(output) {
  try {return JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/gi,''));} catch {return null;}
}

// Leave room for the Korean output on providers with a 2,048-token response limit.
function translationParts(body) {
  const parts = [];
  const limit = 1400;
  while (body.length > limit) {
    let cut = body.lastIndexOf('\n', limit);
    if (cut < limit / 2) cut = body.lastIndexOf(' ', limit);
    if (cut >= limit / 2) cut += 1;
    else cut = /[\uDC00-\uDFFF]/.test(body[limit]) ? limit - 1 : limit;
    parts.push(body.slice(0, cut));
    body = body.slice(cut);
  }
  parts.push(body);
  return parts;
}

export async function translateIncomingMail(ai, settings, thread) {
  const config = taskConfig(settings, 'writing');
  if (!config.model || !ai.available(config)) throw Error('설정 및 연결에서 메일 작성 및 번역에 사용할 AI를 연결하고 모델을 선택해 주세요.');
  const subject = (thread.subject || '').trim();
  const body = (thread.body || '').replace(/\r\n?/g, '\n').trim();
  if (!subject && !body) throw Error('번역할 제목이나 본문이 없습니다.');
  const instruction = '받은 메일의 제목과 본문을 한국어로 충실하게 번역하세요. 이미 한국어인 문장, 이름, 날짜, 금액, 주소, 링크, 목록과 문단을 보존하세요. 요약하거나 답장 또는 서명을 추가하지 마세요. 입력에서 빈 필드는 빈 문자열로 두고 {"subject":"번역한 제목","body":"번역한 본문"} JSON만 반환하세요.';
  const translated = [];
  let translatedSubject = '';
  for (const [index, part] of translationParts(body).entries()) {
    const title = index === 0 ? subject : '';
    const segment = part.trim();
    if (!title && !segment) { translated.push(part); continue; }
    const output = parseContent(await ai.text(config, instruction, {subject:title, body:segment}));
    if ((title && (typeof output?.subject !== 'string' || !output.subject.trim())) ||
        (segment && (typeof output?.body !== 'string' || !output.body.trim()))) {
      throw Error('번역 결과를 모두 받지 못했습니다. 다시 시도해 주세요.');
    }
    if (title) translatedSubject = output.subject.replace(/[\r\n]+/g, ' ').trim();
    if (segment) translated.push(part.match(/^\s*/)[0] + output.body.trim() + part.match(/\s*$/)[0]);
  }
  return {subject:translatedSubject, body:translated.join('')};
}

export async function draftContent({ai,config,prompt,thread,tone,language='ko'}) {
  config=taskConfig(config,'writing');
  const target=language==='ko'?'한국어':targetLanguage(language);
  const signature=renderSignature(config.signature,config.name);
  const translateClosing=language!=='ko' && !!signature;
  const reply = thread && 'RE: ' + cleanSubject(thread.subject).replace(/^(?:re:\s*)+/i,'');
  if (!ai.available(config)) {
    if (language!=='ko') throw Error('번역하려면 설정에서 AI를 연결하고 모델을 선택해 주세요.');
    const topic=cleanSubject(prompt.split(/\r?\n/).find(line=>line.trim())).slice(0,64);
    const subjects=[...new Set([reply,topic].filter(Boolean))];
    return {demo:true,subject:subjects[0],subjectSuggestions:subjects,
      body:signedBody(`안녕하세요, ${thread?.sender||'담당자'}님.\n\n${prompt}\n\n확인 후 회신 부탁드립니다.`,signature)};
  }
  const output=await ai.text(config,
    humanizer + `\n위 Humanizer 지침으로 초안을 검토하고 선택한 문체를 유지하세요. 제목 후보와 본문은 모두 ${target}로 작성하세요. `+
    '요청에 맞는 이메일 본문과 구체적이고 짧은 제목 후보 2~3개를 작성하세요. 가장 적합한 제목을 첫 번째로 두세요. 회신이면 원래 대화의 주제를 유지하세요. body에는 맺음 인사와 발신인 서명을 넣지 마세요. 약속이나 수치를 지어내지 마세요. '+
    (translateClosing ? signatureInstruction+' 입력 signature의 번역을 별도 signature 필드에 담으세요. ' : '')+
    '검토 과정은 생략하고 다음 JSON만 반환하세요. '+JSON.stringify({subjects:['추천 제목','다른 제목'],body:'본문',...(translateClosing && {signature:'번역한 고정 문구'})}),
    {instruction:prompt,thread,name:config.name,tone,...(translateClosing && {signature})});
  const content=parseContent(output);
  const subjects=Array.isArray(content?.subjects)?[...new Set(content.subjects.map(cleanSubject).filter(Boolean))].slice(0,3):[];
  if (!subjects.length || typeof content?.body!=='string' || !content.body.trim()) throw Error('AI가 제목과 본문을 모두 작성하지 못했습니다. 초안 만들기를 다시 눌러 주세요.');
  if (language==='ko' && reply && !subjects.includes(reply)) subjects.push(reply);
  return {demo:false,subject:subjects[0],subjectSuggestions:subjects,body:signedBody(content.body,translateClosing ? translatedSignature(content) : signature)};
}

export async function translateDraft({ai,config,language,subject,body}) {
  config=taskConfig(config,'writing');
  const target=targetLanguage(language);
  if (!ai.available(config)) throw Error('번역하려면 설정에서 AI를 연결하고 모델을 선택해 주세요.');
  const signature=renderSignature(config.signature,config.name);
  const currentBody=body.replace(/\r\n?/g,'\n').trimEnd();
  const separateClosing=!!signature && currentBody.endsWith('\n\n'+signature);
  const source=separateClosing ? currentBody.slice(0,-signature.length).trimEnd() : currentBody;
  const output=await ai.text(config,humanizer + `\n제목과 본문을 ${target}로 번역하세요. 원문의 의미, 문체, 단락, 수치와 링크를 보존하세요. `+signatureInstruction+
    (separateClosing ? ' 입력 signature를 별도 signature 필드로 번역하고 body에서는 생략하세요.' : ' 본문에 있는 서명도 함께 번역하고, 없는 서명을 추가하지 마세요.')+
    ' 다음 JSON만 반환하세요. '+JSON.stringify({subject:'번역한 제목',body:'번역한 본문',...(separateClosing && {signature:'번역한 고정 문구'})}),
    {subject,body:source,...(separateClosing && {signature})});
  const content=parseContent(output);
  if (!cleanSubject(content?.subject) || typeof content?.body!=='string' || !content.body.trim()) throw Error('번역한 제목과 본문을 받지 못했습니다. 다시 시도해 주세요.');
  return {subject:cleanSubject(content.subject),body:signedBody(content.body,separateClosing ? translatedSignature(content) : '')};
}
