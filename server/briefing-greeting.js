import { taskConfig } from '../shared/ai-tasks.js';
import { weatherCities } from '../shared/briefing.js';

export async function currentWeather(city,fetcher=fetch) {
  const [lat,lon]=weatherCities[city];
  const url=new URL('https://api.open-meteo.com/v1/forecast');
  url.search=new URLSearchParams({latitude:lat,longitude:lon,current:'temperature_2m,precipitation',temperature_unit:'celsius',precipitation_unit:'mm'});
  const response=await fetcher(url,{signal:AbortSignal.timeout(3500)});
  if (!response.ok) return null;
  const {current}=await response.json();
  if (!Number.isFinite(current?.temperature_2m) || !Number.isFinite(current.precipitation)) return null;
  return {city,temperatureC:current.temperature_2m,precipitationMm:current.precipitation};
}

const id='briefing-greeting';
const hourMs=3_600_000;
const hourlyMessages={
  9:'좋은 아침이에요. 짧게 답할 수 있는 메일부터 시작해 보세요.',
  10:'오전은 어떻게 보내고 계세요? 기다리는 사람이 있는 답장부터 살펴보세요.',
  11:'점심 전에 답장 하나만 마치고 가볍게 자리에서 일어나 보세요.',
  13:'점심은 잘 드셨어요? 오후 첫 답장은 편한 것부터 시작해 보세요.',
  14:'답장이 길어질 땐 상대에게 꼭 전할 내용부터 적어 보세요.',
  15:'잠깐 어깨를 펴고, 다음 답장을 이어가 보세요.',
  16:'오늘 안에 답이 필요한 메일이 있는지 살펴볼 시간이에요.',
  17:'오늘 마무리할 답장 하나를 골라 보세요.',
};
export function createBriefingGreeting({ai,store,emit,now=Date.now,weather=currentWeather}) {
  async function generate(slot,config,hour,period,previous) {
    let conditions=null;
    try {
      if (config.weatherCity) conditions=await weather(config.weatherCity).catch(()=>null);
      const output=await ai.text(config,
        '메일 브리핑에 표시할 짧은 한국어 존댓말 한 문장을 작성하세요. 아직 회신할 메일이 있는 사용자를 위한 안부나 실천하기 쉬운 조언을 시간대에 맞게 건네세요. 이전 문구와 다른 표현을 사용하세요. 날씨는 제공된 지역과 기상 수치가 있을 때만 언급하세요. 회신 건수, 이름, 제목, 설명, 따옴표 없이 인사말만 반환하세요.',
        {hour,period,previous,weather:conditions});
      const message=output.trim().replace(/\s+/g,' ');
      if (!message || message===previous || message.length>150 || store.get('meta',id)?.slot!==slot) return;
      store.put('meta',{id,slot,message,weatherCity:conditions?.city || ''});
      emit();
    } catch { /* Keep this hour's fallback if the configured model is unavailable. */ }
  }
  return function read(replyCount,settings) {
    if (!replyCount) return {message:'지금 회신할 메일이 없어요. 잠시 숨을 돌리셔도 좋아요.'};
    const slot=Math.floor(now()/hourMs),hour=(slot+9)%24;
    const fallback=hourlyMessages[hour];
    if (!fallback) return {message:'아래 회신 필요 목록에서 남은 메일을 확인해 보세요.'};
    const saved=store.get('meta',id);
    if (saved?.slot===slot) {
      if (saved.weatherCity && saved.weatherCity!==settings.weatherCity) return {message:fallback};
      return {message:saved.message || fallback,weatherCity:saved.weatherCity};
    }
    const config=taskConfig(settings,'other');
    if (config.model && ai.available(config)) {
      // Claim the hour before any I/O so other tabs and server restarts share the same attempt.
      store.put('meta',{id,slot});
      void generate(slot,config,hour,hour<12?'오전':'오후',saved?.message);
    }
    return {message:fallback};
  };
}
