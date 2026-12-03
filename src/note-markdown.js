import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({ html: false, breaks: true });
const taskMarker = /^\[([ xX]?)\](?![(:\[])/;

// Block rules use Markdown's current list/quote indentation and skip literal code.
markdown.block.ruler.before('heading', 'note_shortcuts', (state, line, endLine, silent) => {
  if (state.sCount[line] - state.blkIndent >= 4) return false;
  const start = state.bMarks[line] + state.tShift[line];
  const text = state.src.slice(start, state.eMarks[line]);
  const heading = /^(#{1,6})(?=[^#\s])/.exec(text);
  const task = taskMarker.exec(text);
  if (!heading && !task) return false;
  if (silent) return true;

  let content, tag;
  if (heading) {
    tag = 'h' + heading[1].length;
    content = text.slice(heading[0].length).replace(/\s+#+\s*$/, '').trim();
    state.push('heading_open', tag, 1);
  } else {
    tag = 'label';
    content = text.slice(task[0].length).trim();
    state.push('note_task_open', tag, 1).attrSet('class', 'note-task');
    const checkbox = state.push('note_checkbox', 'input', 0);
    checkbox.attrSet('type', 'checkbox');
    checkbox.attrSet('data-line', String(line));
    checkbox.attrSet('data-column', String(start - (state.src.lastIndexOf('\n', start - 1) + 1)));
    if (task[1].toLowerCase() === 'x') checkbox.attrSet('checked', '');
    if (!content) checkbox.attrSet('aria-label', '할 일');
  }
  const inline = state.push('inline', '', 0);
  inline.content = content;
  inline.children = [];
  inline.map = [line, line + 1];
  state.push(heading ? 'heading_close' : 'note_task_close', tag, -1);
  state.line = line + 1;
  return true;
}, { alt: ['paragraph', 'reference', 'blockquote'] });

export function renderNote(body) {
  return markdown.render(body);
}

export function toggleNoteTask(body, line, column, checked) {
  // Keep original newlines, nesting, and every character outside the selected marker.
  const lines = body.split(/(\r\n|\r|\n)/);
  const index = line * 2;
  const text = lines[index];
  if (text === undefined) return body;
  lines[index] = text.slice(0, column) + text.slice(column).replace(taskMarker, checked ? '[x]' : '[]');
  return lines.join('');
}
