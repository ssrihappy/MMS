import React from 'react';
import {Download} from 'lucide-react';

export function MailBody({html, text, lang}) {
  return html ? <div className="mail-html" dangerouslySetInnerHTML={{__html:html}}/>
    : <p className="original prewrap" lang={lang}>{text || '본문이 비어 있습니다.'}</p>;
}

export function MailFiles({files, path}) {
  return files.map((file, index) => {
    const url = '/api'+path+'/attachments/'+index;
    const preview = url+'?preview=1';
    return <div key={index} className="mail-file">
      {file.previewable && !file.inBody && file.type.startsWith('image/') &&
        <a href={preview} target="_blank" rel="noreferrer"><img src={preview} alt={file.name} loading="lazy"/></a>}
      <div className="mail-file-actions">
        <a className="file-download" href={url} download><span>{file.name}</span>
          <small>{file.size.toLocaleString('ko-KR')} B</small><Download size={14}/></a>
        {file.previewable && <a href={preview} target="_blank" rel="noreferrer" aria-label={file.name+' 미리보기'}>미리보기</a>}
      </div>
    </div>;
  });
}
