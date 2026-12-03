import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Pencil, Plus, Trash2 } from 'lucide-react';
import { renderNote, toggleNoteTask } from './note-markdown.js';

function NoteMarkdown({ body, label, busy, onChange }) {
  const html = useMemo(() => renderNote(body), [body]);
  function toggle(event) {
    const input = event.target;
    if (!input.matches('input[type="checkbox"][data-line]')) return;
    event.preventDefault();
    if (!busy) onChange(toggleNoteTask(body, Number(input.dataset.line), Number(input.dataset.column), input.checked));
  }
  return <article className="note-markdown" aria-label={label} onClick={toggle}
    dangerouslySetInnerHTML={{ __html: html }}/>;
}

function NoteReader({ note, busy, onEdit, onDelete, onChange }) {
  return <section className="panel editor note-reader">
    <div className="section-heading">
      <span><FileText size={16}/> Markdown 메모</span>
      <div className="inline">
        <button className="button" disabled={busy} onClick={onEdit}><Pencil size={14}/>수정</button>
        <button className="button" disabled={busy} onClick={onDelete}><Trash2 size={14}/>삭제</button>
      </div>
    </div>
    <h2 className="note-title">{note.title}</h2>
    {note.body
      ? <NoteMarkdown body={note.body} label="메모 내용" busy={busy} onChange={onChange}/>
      : <p className="note-markdown subtle">내용이 비어 있습니다.</p>}
  </section>;
}

function NoteEditor({ note, api, run, busy, onSaved }) {
  const [draft, setDraft] = useState(() => ({ title: note.title, body: note.body || '' }));
  const [status, setStatus] = useState('저장됨');
  const latest = useRef(draft);
  const persisted = useRef(draft);
  const pending = useRef(Promise.resolve());
  const path = '/notes/' + encodeURIComponent(note.id);

  // Serialize timed and manual saves so an earlier edit cannot overwrite a later one.
  function persist(snapshot) {
    const save = pending.current.then(async () => {
      if (persisted.current !== snapshot) {
        await api(path, 'PUT', snapshot);
        persisted.current = snapshot;
      }
      return true;
    });
    pending.current = save.catch(() => {});
    return save;
  }

  useEffect(() => {
    if (persisted.current === draft) return;
    const timer = setTimeout(() => {
      persist(draft).then(() => {
        if (latest.current === draft) setStatus('자동 저장됨');
      }).catch(error => {
        if (latest.current === draft) setStatus(error.message || '저장 실패');
      });
    }, 900);
    return () => clearTimeout(timer);
  }, [draft]);

  useEffect(() => () => {
    if (latest.current !== persisted.current) persist(latest.current).catch(() => {});
  }, []);

  function change(field, value) {
    const next = { ...latest.current, [field]: value };
    latest.current = next;
    setDraft(next);
    setStatus('저장 대기');
  }

  async function finish() {
    if (await run(() => persist(latest.current), '메모를 저장했습니다.')) onSaved();
  }

  return <section className="panel editor">
    <div className="section-heading">
      <span><FileText size={16}/> Markdown 메모</span><span role="status">{status}</span>
    </div>
    <input aria-label="메모 제목" className="title-input" maxLength={200} value={draft.title}
      disabled={busy} onChange={event => change('title', event.target.value)}/>
    <div className="note-edit-panes">
      <textarea aria-label="메모 내용" placeholder={'##제목\n[] 할 일'} value={draft.body}
        disabled={busy} onChange={event => change('body', event.target.value)}/>
      <div className="note-preview">
        <h3>미리보기</h3>
        <NoteMarkdown body={draft.body} label="메모 미리보기" busy={busy} onChange={body => change('body', body)}/>
      </div>
    </div>
    <div className="editor-footer">
      <button className="button primary" disabled={busy || !draft.title.trim()} onClick={finish}>저장</button>
      <details>
        <summary>이전 버전 {note.versions?.length || 0}개</summary>
        {note.versions?.map((version, index) => <div key={index}>
          <button className="text-btn" disabled={busy} onClick={() => change('body', version.body)}>
            {new Date(version.at).toLocaleString('ko-KR')} 내용 불러오기
          </button>
        </div>)}
      </details>
    </div>
  </section>;
}

export default function NotesPage({ notes, api, run, busy, children }) {
  const [selectedId, setSelectedId] = useState(notes[0]?.id);
  const [editingId, setEditingId] = useState(null);
  const note = notes.find(item => item.id === selectedId) || notes[0];

  async function create() {
    const created = await run(() => api('/notes', 'POST', { title: '새 메모', body: '' }));
    if (created) {
      setSelectedId(created.id);
      setEditingId(created.id);
    }
  }

  function remove() {
    if (window.confirm(`‘${note.title}’ 메모를 삭제할까요?`)) {
      run(() => api('/notes/' + encodeURIComponent(note.id), 'DELETE'), '메모를 삭제했습니다.');
    }
  }

  return <div className="notes-layout">
    <section className="panel note-list">
      <div className="section-heading">
        <h2>내 메모</h2>
        <button className="icon-btn" aria-label="새 메모" disabled={busy} onClick={create}><Plus size={19}/></button>
      </div>
      {notes.map(item => <button key={item.id} disabled={busy}
        className={note?.id === item.id ? 'note-link selected' : 'note-link'}
        aria-current={note?.id === item.id || undefined}
        onClick={() => { if (item.id !== note?.id) { setSelectedId(item.id); setEditingId(null); } }}>
        <FileText size={17}/><div><b>{item.title}</b><small>{new Date(item.updatedAt).toLocaleDateString('ko-KR')}</small></div>
      </button>)}
    </section>
    {!note ? children : editingId === note.id
      ? <NoteEditor key={note.id} note={note} api={api} run={run} busy={busy} onSaved={() => setEditingId(null)}/>
      : <NoteReader note={note} busy={busy} onEdit={() => setEditingId(note.id)} onDelete={remove}
          onChange={body => run(() => api('/notes/' + encodeURIComponent(note.id), 'PUT', { title: note.title, body }))}/>}
  </div>;
}
