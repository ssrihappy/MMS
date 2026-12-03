import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { createBriefingGreeting, currentWeather } from '../server/briefing-greeting.js';
import { parseSettings } from '../server/settings.js';

const config={provider:'openai',aiAssignments:{other:'strata'},strataModel:'local'};
function setup() {
  let time,record;
  const calls=[];
  const deps={ai:{available:()=>true,text:async(model,prompt,data)=>{
    calls.push({model,prompt,data});return '답장이 짧아도 마음은 전해져요.';
  }},store:{get:()=>record,put:(_kind,value)=>{record=value;}},emit:()=>{},now:()=>time};
  return {deps,calls,at:value=>{time=Date.parse('2026-12-03T'+value+':00+09:00');}};
}

test('briefing calls the assigned model once per Korean work hour and reacts immediately to zero replies',async()=>{
  const {deps,calls,at}=setup(),read=createBriefingGreeting(deps);
  at('08:59');read(1,config);assert.equal(calls.length,0);
  at('09:00');assert.match(read(0,config).message,/회신할 메일이 없어요/);assert.equal(calls.length,0);
  read(1,config);read(2,config);await settle();
  assert.equal(calls.length,1);assert.equal(calls[0].model.model,'local');assert.equal(calls[0].data.period,'오전');
  assert.match(read(2,config).message,/답장이 짧아도/);
  assert.match(read(0,config).message,/회신할 메일이 없어요/);
  at('09:59');createBriefingGreeting(deps)(3,config);assert.equal(calls.length,1);
  at('10:00');read(1,config);await settle();assert.equal(calls.length,2);
  assert.equal(calls[1].data.previous,'답장이 짧아도 마음은 전해져요.');
  assert.notEqual(read(1,config).message,calls[1].data.previous);
  at('12:00');read(1,config);assert.equal(calls.length,2);
  at('13:00');read(1,config);await settle();assert.equal(calls[2].data.period,'오후');
  at('17:59');read(1,config);await settle();assert.equal(calls.length,4);
  at('18:00');read(1,config);assert.equal(calls.length,4);
});

test('missing weather or AI leaves a usable greeting and failed AI calls are not repeated',async()=>{
  const {deps,calls,at}=setup();at('10:00');
  deps.weather=async()=>{throw Error('unavailable');};
  let attempts=0;
  deps.ai.text=async(_config,_prompt,data)=>{attempts++;assert.equal(data.weather,null);throw Error('offline');};
  const read=createBriefingGreeting(deps),settings={...config,weatherCity:'서울'};
  deps.ai.available=()=>false;assert.match(read(3,settings).message,/오전/);assert.equal(attempts,0);
  deps.ai.available=()=>true;read(3,settings);await settle();assert.match(read(3,settings).message,/오전/);await settle();
  assert.equal(attempts,1);assert.equal(calls.length,0);
});

test('only a selected city supplies measured weather and its attribution',async()=>{
  const {deps,calls,at}=setup();at('14:00');
  deps.weather=city=>currentWeather(city,async url=>{
    assert.equal(url.hostname,'api.open-meteo.com');
    assert.equal(url.searchParams.get('current'),'temperature_2m,precipitation');
    return {ok:true,json:async()=>({current:{temperature_2m:11,precipitation:0}})};
  });
  const read=createBriefingGreeting(deps),settings=parseSettings(config,{weatherCity:'부산'});
  read(2,settings);await settle();
  assert.deepEqual(calls[0].data.weather,{city:'부산',temperatureC:11,precipitationMm:0});
  assert.equal(read(1,settings).weatherCity,'부산');
  assert.throws(()=>parseSettings(config,{weatherCity:'unknown'}),/지역/);
});
