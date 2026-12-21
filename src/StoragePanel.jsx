import React, { useCallback, useEffect, useState } from 'react';
import { HardDrive, RefreshCw } from 'lucide-react';

function size(bytes) {
  if (bytes == null) return '확인 불가';
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < 4) { value /= 1024; unit++; }
  return value.toLocaleString('ko-KR', {maximumFractionDigits:1}) + ' ' + ['B','KiB','MiB','GiB','TiB'][unit];
}

export default function StoragePanel({api}) {
  const [info,setInfo] = useState(null);
  const [job,setJob] = useState(null);
  const [pending,setPending] = useState(false);
  const [error,setError] = useState('');
  const load = useCallback(async (optimize = false) => {
    setPending(true);
    setError('');
    try {
      const data = optimize ? await api('/storage/optimize','POST',{confirm:'optimize'}) : await api('/storage');
      if (!data.job.running) setInfo(data);
      setJob(data.job);
    } catch (e) { setError(e.message); setJob(null); }
    finally { setPending(false); }
  }, [api]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!job?.running) return;
    const timer = setTimeout(() => load(), 1200);
    return () => clearTimeout(timer);
  }, [job,load]);

  const busy = pending || job?.running;
  const result = job?.result;
  const low = info && (info.freeFiles === 0 || (info.availableBytes != null && info.availableBytes < info.reserveBytes));
  function optimize() {
    if (window.confirm('기존 메일 원문과 첨부파일을 무손실 압축하고 DB의 빈 공간을 회수할까요?\n\n메일은 삭제되지 않습니다. 원문을 열려면 MMS 0.2.7 이상이 필요합니다. 작업 중에는 자동 수집이 잠시 멈춥니다.')) load(true);
  }
  return <section className="panel settings-panel storage-panel" aria-labelledby="storage-heading">
    <div className="storage-heading">
      <h2 id="storage-heading"><HardDrive size={17}/>서버 저장 공간</h2>
      <button className="text-btn" disabled={busy} onClick={()=>load()}><RefreshCw size={13}/>사용량 새로고침</button>
    </div>
    {info && <>
      <div className={'storage-free' + (low ? ' low' : '')}>
        <strong>사용 가능 {size(info.availableBytes)}</strong>
        {info.totalBytes != null && <span>전체 {size(info.totalBytes)}</span>}
      </div>
      {low && <p role="alert" className="warning">{info.freeFiles === 0 ? '새 파일을 만들 수 없습니다. 서버의 inode를 확인해 주세요.' :
        '여유 공간이 부족해 메일 수집을 보류했습니다. 서버에서 먼저 공간을 확보해 주세요.'}</p>}
      <dl className="storage-stats">
        <div><dt>메일 DB</dt><dd>{size(info.mailBytes)}</dd></div>
        <div><dt>업무·계정 DB</dt><dd>{size(info.workBytes+info.accountBytes)}</dd></div>
        <div><dt>업데이트 {info.updateCount > 0 && '('+info.updateCount+'개)'}</dt><dd>{size(info.updateBytes)}</dd></div>
        {info.installBytes !== undefined && <div><dt>LXC 설치 폴더</dt><dd>{size(info.installBytes)}</dd></div>}
        {info.browserBytes > 0 && <div><dt>웹메일 브라우저</dt><dd>{size(info.browserBytes)}</dd></div>}
      </dl>
      <p>메일 DB에 저장된 원문·첨부파일 {size(info.originalBytes)} · DB에서 다시 쓸 수 있는 공간 {size(info.reusableBytes)}</p>
      {info.packedCount > 0 && <p>원문 {info.packedCount.toLocaleString('ko-KR')}건을 압축해 {size(info.savedBytes)} 절약했습니다.</p>}
      {info.skippedUpdates > 0 && <p>수정되었거나 확인할 수 없는 업데이트 폴더는 그대로 두었습니다.</p>}
      <p>새 원문은 용량이 줄어들 때만 무손실 압축합니다. 기존 메일도 삭제 없이 최적화할 수 있습니다.</p>
      <button className="button" onClick={optimize} disabled={busy || low || (!info.candidates && !info.reusableBytes)}>저장 공간 최적화</button>
    </>}
    <div role="status">
      {pending && !info && !job && <p>사용량을 확인하고 있습니다.</p>}
      {job?.running && <p>기존 메일을 최적화하고 있습니다. 이 화면을 닫아도 작업은 계속됩니다.</p>}
      {result && <p>원문 {result.compressed}건 압축 · DB 파일 {size(result.releasedBytes)} 회수
        {result.deferred > 0 && <> · 임시 공간 부족으로 {result.deferred}건 보류</>}
        {result.needsSpace && <> · 임시 공간이 부족해 DB 파일 축소를 보류했습니다. DB의 빈 공간은 재사용합니다.</>}</p>}
    </div>
    {(error || job?.error) && <p role="alert" className="warning">{error || job.error}</p>}
  </section>;
}
