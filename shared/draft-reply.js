export function draftBodyWithOriginal(draft) {
  return draft.originalQuote && draft.includeOriginal !== false
    ? draft.body.trimEnd() + '\n\n' + draft.originalQuote
    : draft.body;
}
