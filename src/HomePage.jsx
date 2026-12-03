import React from 'react';
import { ArrowRight, ArrowUpRight, CalendarDays, Check, CheckSquare, Laptop, Mail, PenLine, Sparkles } from 'lucide-react';
import './home.css';

const shortcuts = [
  { page: 'todos', icon: CheckSquare, title: '할 일', detail: '메일에서 찾은 요청을 체크리스트로 확인하세요.' },
  { page: 'calendar', icon: CalendarDays, title: '캘린더', detail: '메일에 담긴 약속과 마감일을 모아 보세요.' },
  { page: 'drafts', icon: PenLine, title: '초안 작성', detail: '전할 내용을 적고 AI와 함께 답장을 다듬으세요.' },
];

function MailIllustration() {
  return <div className="mail-art" aria-hidden="true">
    <div className="mail-orbit" />
    <div className="art-stage">
      <span className="loose-mail loose-back"><Mail /></span>
      <span className="loose-mail loose-front"><Mail /></span>
      <div className="art-envelope">
        <div className="art-paper paper-back" />
        <div className="art-paper paper-front"><i/><i/><i/></div>
        <div className="envelope-pocket"><Sparkles size={30}/></div>
      </div>
      <div className="sorted-mail sorted-reply"><span><PenLine/></span>회신 필요</div>
      <div className="sorted-mail sorted-task"><span><Check/></span>할 일</div>
    </div>
  </div>;
}

export default function HomePage({ go }) {
  return <div className="mms-home">
    <section className="home-hero" aria-labelledby="home-title">
      <div className="home-intro">
        <span className="home-wordmark">My Mail Secretary</span>
        <h1 id="home-title">쌓인 메일에서<br/><em>오늘 할 일</em>을 찾다.</h1>
        <p>AI가 회신이 필요한 메일을 가려내고 할 일을 추립니다.<br/>오늘의 브리핑에서 첫 답장을 시작하세요.</p>
        <button className="home-primary" onClick={()=>go('today')}>오늘의 브리핑 열기 <ArrowRight size={17}/></button>
      </div>
      <MailIllustration/>
    </section>
    <div className="home-guides">
      <section className="home-guide">
        <h2><Laptop size={20}/> 설치와 연결</h2>
        <ol className="setup-steps">
          <li><strong>MMS 실행</strong><p>Windows 설치 후 시작 메뉴에서 <b>MMS 시작</b>을 선택하세요. Linux에서는 터미널에서 <code>mms start</code>를 실행하세요.</p></li>
          <li><strong>브라우저에서 접속</strong><p>브라우저에서 <code>http://localhost:4317</code>을 여세요. 포트를 변경했다면 설정한 번호를 사용하세요.</p></li>
          <li><strong>메일과 AI 연결</strong><p>설정에서 수신 계정과 앱 비밀번호를 등록하고 메일 분류와 작성에 쓸 AI 모델을 선택하세요.</p>
            <button onClick={()=>go('settings')}>설정 및 연결 열기 <ArrowRight size={14}/></button>
          </li>
        </ol>
      </section>
      <section className="home-guide">
        <h2><Mail size={20}/> MMS 사용하기</h2>
        <div className="home-shortcuts">{shortcuts.map(({page, icon: Icon, title, detail})=>
          <button key={page} onClick={()=>go(page)}>
            <span className="shortcut-icon"><Icon size={18}/></span>
            <span><strong>{title}</strong><small>{detail}</small></span>
            <ArrowUpRight size={16}/>
          </button>)}</div>
      </section>
    </div>
  </div>;
}
